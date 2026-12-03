import {
  ApplicationFailure,
  CancelledFailure,
  Client,
  TimeoutFailure,
  WorkflowExecutionAlreadyStartedError,
  WorkflowFailedError,
  WorkflowNotFoundError,
} from '@temporalio/client';
import { HotelSearchInput, HotelSearchResult, SearchProgress } from '../shared/types';
import { ALL_SUPPLIERS_FAILED, workflowIdFor } from '../temporal/policy';
import type { hotelSearchWorkflow } from '../temporal/workflows';

export type SearchErrorCode =
  | 'ALL_SUPPLIERS_FAILED'
  | 'CANCELLED'
  | 'TIMED_OUT'
  | 'DUPLICATE_SEARCH'
  | 'NOT_FOUND'
  | 'UNAVAILABLE'
  | 'INTERNAL';

export class SearchError extends Error {
  constructor(
    readonly code: SearchErrorCode,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = 'SearchError';
  }
}

/** What the HTTP layer needs. Lets the API be tested without a Temporal server. */
export interface HotelSearchService {
  search(searchId: string, input: HotelSearchInput): Promise<HotelSearchResult>;
  cancel(searchId: string): Promise<void>;
  /** Live status of each supplier for a search (running or finished). */
  progress(searchId: string): Promise<SearchProgress>;
}

export class TemporalHotelSearchService implements HotelSearchService {
  constructor(
    private readonly client: Client,
    private readonly taskQueue: string,
  ) {}

  async search(searchId: string, input: HotelSearchInput): Promise<HotelSearchResult> {
    try {
      const handle = await this.client.workflow.start<typeof hotelSearchWorkflow>('hotelSearchWorkflow', {
        taskQueue: this.taskQueue,
        workflowId: workflowIdFor(searchId),
        args: [input],
        // Safety net: a search should never hang around if no worker is running.
        workflowExecutionTimeout: '30s',
      });
      return await handle.result();
    } catch (err) {
      throw toSearchError(err);
    }
  }

  async cancel(searchId: string): Promise<void> {
    try {
      await this.client.workflow.getHandle(workflowIdFor(searchId)).cancel();
    } catch (err) {
      if (err instanceof WorkflowNotFoundError) {
        throw new SearchError('NOT_FOUND', 'No running search with that id');
      }
      throw toSearchError(err);
    }
  }

  async progress(searchId: string): Promise<SearchProgress> {
    try {
      return await this.client.workflow.getHandle(workflowIdFor(searchId)).query<SearchProgress>('progress');
    } catch (err) {
      if (err instanceof WorkflowNotFoundError) {
        throw new SearchError('NOT_FOUND', 'No search with that id');
      }
      throw toSearchError(err);
    }
  }
}

export function toSearchError(err: unknown): SearchError {
  if (err instanceof SearchError) return err;

  if (err instanceof WorkflowExecutionAlreadyStartedError) {
    return new SearchError('DUPLICATE_SEARCH', 'A search with this id is already running');
  }

  if (err instanceof WorkflowFailedError) {
    const cause = err.cause;
    if (cause instanceof ApplicationFailure && cause.type === ALL_SUPPLIERS_FAILED) {
      return new SearchError(
        'ALL_SUPPLIERS_FAILED',
        'Both suppliers are unavailable right now. Please try again in a moment.',
        cause.details?.[0],
      );
    }
    if (cause instanceof CancelledFailure) {
      return new SearchError('CANCELLED', 'The search was cancelled');
    }
    if (cause instanceof TimeoutFailure) {
      return new SearchError('TIMED_OUT', 'The search took too long. Please try again.');
    }
    return new SearchError('INTERNAL', 'The search failed unexpectedly');
  }

  // Typically the Temporal server is not reachable.
  return new SearchError('UNAVAILABLE', 'The search service is unavailable. Please try again later.');
}

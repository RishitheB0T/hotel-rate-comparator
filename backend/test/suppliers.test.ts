import express from 'express';
import request from 'supertest';
import { createApp } from '../src/server/app';
import { hotelsFor, nightsBetween } from '../src/suppliers/catalog';
import { SupplierSimulationSettings, createSupplierRouter } from '../src/suppliers/router';

const QUERY = { city: 'London', checkIn: '2030-06-01', checkOut: '2030-06-03' };

function supplierApp(settings: Partial<SupplierSimulationSettings> = {}) {
  const app = express();
  app.use('/supplierA', createSupplierRouter('A', { delayMs: 50, timeoutMs: 300, ...settings }));
  app.use('/supplierB', createSupplierRouter('B', { delayMs: 50, timeoutMs: 300, ...settings }));
  return app;
}

describe('mock supplier APIs', () => {
  it.each(['A', 'B'])('Supplier %s returns hotels with hotelId, name and price', async (supplier) => {
    const res = await request(supplierApp()).get(`/supplier${supplier}/hotels`).query(QUERY);

    expect(res.status).toBe(200);
    expect(res.body.supplier).toBe(`Supplier ${supplier}`);
    expect(res.body.hotels.length).toBeGreaterThan(0);
    for (const hotel of res.body.hotels) {
      expect(hotel).toEqual({ hotelId: expect.any(String), name: expect.any(String), price: expect.any(Number) });
      expect(hotel.price).toBeGreaterThan(0);
    }
  });

  it('prices the same hotel differently per supplier, and by number of nights', () => {
    const a = hotelsFor('A', 'london', '2030-06-01', '2030-06-02');
    const b = hotelsFor('B', 'london', '2030-06-01', '2030-06-02');
    expect(a.map((h) => h.hotelId)).toEqual(b.map((h) => h.hotelId));
    expect(a.some((h, i) => h.price !== b[i].price)).toBe(true);

    const twoNights = hotelsFor('A', 'london', '2030-06-01', '2030-06-03');
    expect(twoNights[0].price).toBeCloseTo(a[0].price * 2, 1);
    expect(nightsBetween('2030-06-01', '2030-06-08')).toBe(7);
  });

  it('returns an empty list for a city it does not cover', async () => {
    const res = await request(supplierApp()).get('/supplierA/hotels').query({ ...QUERY, city: 'Atlantis' });
    expect(res.status).toBe(200);
    expect(res.body.hotels).toEqual([]);
  });

  it('rejects requests without the required parameters', async () => {
    const res = await request(supplierApp()).get('/supplierA/hotels').query({ city: 'London' });
    expect(res.status).toBe(400);
  });

  it('rejects unknown behaviours', async () => {
    const res = await request(supplierApp()).get('/supplierA/hotels').query({ ...QUERY, behavior: 'explode' });
    expect(res.status).toBe(400);
  });

  describe('simulated behaviours', () => {
    it('empty: responds 200 with no hotels', async () => {
      const res = await request(supplierApp()).get('/supplierA/hotels').query({ ...QUERY, behavior: 'empty' });
      expect(res.status).toBe(200);
      expect(res.body.hotels).toEqual([]);
    });

    it('error: responds with a server error', async () => {
      const res = await request(supplierApp()).get('/supplierB/hotels').query({ ...QUERY, behavior: 'error' });
      expect(res.status).toBe(500);
      expect(res.body.error).toMatch(/unavailable/);
    });

    it('delay: answers, but only after the configured delay', async () => {
      const started = Date.now();
      const res = await request(supplierApp({ delayMs: 150 })).get('/supplierA/hotels').query({ ...QUERY, behavior: 'delay' });
      expect(res.status).toBe(200);
      expect(res.body.hotels.length).toBeGreaterThan(0);
      expect(Date.now() - started).toBeGreaterThanOrEqual(140);
    });

    it('timeout: takes longer than the caller is willing to wait', async () => {
      await expect(
        request(supplierApp({ timeoutMs: 2_000 })).get('/supplierA/hotels').query({ ...QUERY, behavior: 'timeout' }).timeout(200),
      ).rejects.toThrow(/Timeout/);
    });

    it('flaky: fails twice for the same request id, then succeeds', async () => {
      const app = supplierApp();
      const call = () => request(app).get('/supplierA/hotels').query({ ...QUERY, behavior: 'flaky', requestId: 'search-1' });

      expect((await call()).status).toBe(500);
      expect((await call()).status).toBe(500);
      const third = await call();
      expect(third.status).toBe(200);
      expect(third.body.hotels.length).toBeGreaterThan(0);

      // A different search starts with a clean slate.
      const other = await request(app).get('/supplierA/hotels').query({ ...QUERY, behavior: 'flaky', requestId: 'search-2' });
      expect(other.status).toBe(500);
    });

    it('random: picks a behaviour using the random source', async () => {
      const alwaysError = supplierApp({ random: () => 0.8 }); // 0-0.5 normal, -0.65 delay, -0.75 empty, -0.9 error
      const res = await request(alwaysError).get('/supplierA/hotels').query({ ...QUERY, behavior: 'random' });
      expect(res.status).toBe(500);
    });

    it('uses the configured default behaviour when the request does not ask for one', async () => {
      const res = await request(supplierApp({ defaultBehavior: 'empty' })).get('/supplierA/hotels').query(QUERY);
      expect(res.body.hotels).toEqual([]);
    });
  });
});

describe('app', () => {
  it('serves both suppliers and a health check', async () => {
    const app = createApp();
    expect((await request(app).get('/health')).body).toEqual({ status: 'ok' });
    expect((await request(app).get('/supplierA/hotels').query(QUERY)).status).toBe(200);
    expect((await request(app).get('/supplierB/hotels').query(QUERY)).status).toBe(200);
    expect((await request(app).get('/nope')).status).toBe(404);
  });
});

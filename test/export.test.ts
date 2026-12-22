import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { csrf, PIN, startHarness, type Harness } from './helpers.js';

let h: Harness;
let originalId = '';

beforeAll(async () => {
  h = await startHarness();
  const punch = async (sub: string, path: string, at: string) => {
    h.clock.now = new Date(at);
    return request(h.app)
      .post(`/api/v1/timeclock/${path}`)
      .set('Cookie', await h.staffCookie(sub))
      .use(csrf)
      .send({ pin: PIN });
  };
  const opened = await punch('ana', 'clock-in', '2026-10-05T07:00:00.000Z');
  originalId = String(opened.body.id);
  await punch('ana', 'clock-out', '2026-10-05T15:30:00.000Z');
  await punch('luis', 'clock-in', '2026-10-06T16:00:00.000Z');
  await punch('luis', 'clock-out', '2026-10-06T20:15:00.000Z');
  h.clock.now = new Date('2026-10-07T09:00:00.000Z');
  await request(h.app)
    .patch(`/api/v1/timeclock/entries/${String(opened.body.id)}`)
    .set('Cookie', await h.ownerCookie())
    .use(csrf)
    .send({ clock_in_at: '2026-10-05T06:45:00.000Z', reason: '=HYPERLINK("x") olvidó fichar' });
});
afterAll(() => h.close());

const exportAs = async (format: string, cookie: string) =>
  request(h.app).get(`/api/v1/timeclock/entries?month=2026-10&format=${format}`).set('Cookie', cookie).buffer(true);

describe('GET /timeclock/entries?format=csv', () => {
  it('downloads the month as CSV with Madrid times, hours with a decimal comma and the corrected history', async () => {
    const res = await exportAs('csv', await h.ownerCookie());
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/^text\/csv/);
    expect(res.headers['content-disposition']).toBe('attachment; filename="registro-jornada-2026-10.csv"');
    expect(res.text.split('\r\n')).toEqual([
      'Empleado,Fecha,Entrada,Salida,Horas,Método,Estado,Corregido por,Motivo,Corrige a',
      `Ana Núñez,2026-10-05,2026-10-05 08:45,2026-10-05 17:30,"8,75",owner,corregido,Olga Vega,"'=HYPERLINK(""x"") olvidó fichar",${originalId}`,
      'Ana Núñez,2026-10-05,2026-10-05 09:00,2026-10-05 17:30,"8,50",pin,sustituido,,,',
      'Luis Gil,2026-10-06,2026-10-06 18:00,2026-10-06 22:15,"4,25",pin,original,,,',
      '',
    ]);
  });

  it('gives a staff member only their own rows', async () => {
    const res = await exportAs('csv', await h.staffCookie('luis'));
    expect(res.text).toContain('Luis Gil,');
    expect(res.text).not.toContain('ana,');
    expect(res.text).not.toContain('Ana Núñez');
  });
});

describe('GET /timeclock/entries?format=pdf', () => {
  it('downloads the month as a PDF document with every entry', async () => {
    const res = await exportAs('pdf', await h.ownerCookie());
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('application/pdf');
    expect(res.headers['content-disposition']).toBe('attachment; filename="registro-jornada-2026-10.pdf"');
    const text = Buffer.from(res.body as Buffer).toString('latin1');
    expect(text.startsWith('%PDF-1.4')).toBe(true);
    expect(text.trimEnd().endsWith('%%EOF')).toBe(true);
    expect(text).toContain('Registro de jornada 2026-10');
    expect(text).toContain('Luis Gil');
    expect(text).toContain('Ana Núñez');
    expect(text).toContain('Olga');
    expect(text).toContain('sustituido');
  });
});

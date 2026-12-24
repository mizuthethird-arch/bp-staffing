import { expectMatchesOpenApi } from '@barpraza/testing';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { csrf, PIN, startHarness, type Harness } from './helpers.js';

let h: Harness;
let originalId = '';

async function punch(sub: string, path: 'clock-in' | 'clock-out', at: string) {
  h.clock.now = new Date(at);
  return request(h.app)
    .post(`/api/v1/timeclock/${path}`)
    .set('Cookie', await h.staffCookie(sub))
    .use(csrf)
    .send({ pin: PIN });
}

async function shift(sub: string, from: string, to: string) {
  expect((await punch(sub, 'clock-in', from)).status).toBe(201);
  expect((await punch(sub, 'clock-out', to)).status).toBe(200);
}

beforeAll(async () => {
  h = await startHarness();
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

const exportAs = async (format: string, cookie: string, month = '2026-10', filter = '') =>
  request(h.app)
    .get(`/api/v1/timeclock/entries?month=${month}&format=${format}${filter}`)
    .set('Cookie', cookie)
    .buffer(true);

const totalsOf = (csv: string) => csv.split('\r\n').filter((line) => line.includes(',Total '));

describe('GET /timeclock/entries?format=csv', () => {
  it('downloads the month as CSV with Madrid times, hours with a decimal comma, the corrected history and the totals', async () => {
    const res = await exportAs('csv', await h.ownerCookie());
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/^text\/csv/);
    expect(res.headers['content-disposition']).toBe('attachment; filename="registro-jornada-2026-10.csv"');
    expect(res.text.split('\r\n')).toEqual([
      'Empleado,Fecha,Entrada,Salida,Horas,Método,Estado,Corregido por,Motivo,Corrige a',
      `Ana Núñez,2026-10-05,2026-10-05 08:45,2026-10-05 17:30,"8,75",owner,corregido,Olga Vega,"'=HYPERLINK(""x"") olvidó fichar",${originalId}`,
      'Ana Núñez,2026-10-05,2026-10-05 09:00,2026-10-05 17:30,"8,50",pin,sustituido,,,',
      'Luis Gil,2026-10-06,2026-10-06 18:00,2026-10-06 22:15,"4,25",pin,original,,,',
      'Ana Núñez,Total 2026-10,,,"8,75",,total,,,',
      'Luis Gil,Total 2026-10,,,"4,25",,total,,,',
      '',
    ]);
  });

  it('gives a staff member only their own rows', async () => {
    const res = await exportAs('csv', await h.staffCookie('luis'));
    expect(res.text).toContain('Luis Gil,');
    expect(res.text).not.toContain('ana,');
    expect(res.text).not.toContain('Ana Núñez');
    expect(totalsOf(res.text)).toEqual(['Luis Gil,Total 2026-10,,,"4,25",,total,,,']);
  });

  it('gives only the total of the person in staff_id', async () => {
    const res = await exportAs('csv', await h.ownerCookie(), '2026-10', '&staff_id=luis');
    expect(totalsOf(res.text)).toEqual(['Luis Gil,Total 2026-10,,,"4,25",,total,,,']);
  });

  it('gives only the header for a month without entries', async () => {
    const res = await exportAs('csv', await h.ownerCookie(), '2026-01');
    expect(res.text).toBe('Empleado,Fecha,Entrada,Salida,Horas,Método,Estado,Corregido por,Motivo,Corrige a\r\n');
  });

  it('says in the total how many entries have no clock-out', async () => {
    await shift('pablo', '2026-11-10T08:00:00.000Z', '2026-11-10T10:00:00.000Z');
    await punch('pablo', 'clock-in', '2026-11-11T08:00:00.000Z');
    const res = await exportAs('csv', await h.ownerCookie(), '2026-11');
    expect(totalsOf(res.text)).toEqual(['Pablo Soto,Total 2026-11,,,"2,00",,total,,1 registro sin salida,']);
  });

  it('counts a shift in the month of its clock-in in Madrid', async () => {
    await shift('marta', '2026-08-31T21:30:00.000Z', '2026-09-01T05:30:00.000Z');
    await shift('luis', '2026-08-31T22:30:00.000Z', '2026-08-31T23:30:00.000Z');
    const owner = await h.ownerCookie();
    const august = await exportAs('csv', owner, '2026-08');
    expect(totalsOf(august.text)).toEqual(['Marta Ríos,Total 2026-08,,,"8,00",,total,,,']);
    const september = await exportAs('csv', owner, '2026-09');
    expect(totalsOf(september.text)).toEqual(['Luis Gil,Total 2026-09,,,"1,00",,total,,,']);
  });

  it.each([
    ['2026-03', '2026-03-28T23:00:00.000Z', '2026-03-29T04:00:00.000Z', '5,00'],
    ['2025-10', '2025-10-25T22:00:00.000Z', '2025-10-26T05:00:00.000Z', '7,00'],
  ])('counts the real hours from 00:00 to 06:00 on the clock change of %s', async (month, from, to, hours) => {
    await shift('marta', from, to);
    const res = await exportAs('csv', await h.ownerCookie(), month);
    expect(res.text).toContain(' 00:00,');
    expect(res.text).toContain(' 06:00,');
    expect(totalsOf(res.text)).toEqual([`Marta Ríos,Total ${month},,,"${hours}",,total,,,`]);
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
    expect(text).toContain('(Ana Núñez | Total 2026-10 |  |  | 8,75 |  | total |  |  | ) Tj');
    expect(text).toContain('(Luis Gil | Total 2026-10 |  |  | 4,25 |  | total |  |  | ) Tj');
  });

  it('gives a staff member only their own total', async () => {
    const res = await exportAs('pdf', await h.staffCookie('luis'));
    const text = Buffer.from(res.body as Buffer).toString('latin1');
    expect(text.match(/Total 2026-10/g)).toHaveLength(1);
    expect(text).toContain('(Luis Gil | Total 2026-10 |');
  });
});

describe('GET /timeclock/entries?format=json', () => {
  it('has the entries without totals', async () => {
    const res = await exportAs('json', await h.ownerCookie());
    expect(res.status).toBe(200);
    expectMatchesOpenApi(res, 'staffing', 'getTimeclockEntries');
    expect(Object.keys(res.body as object)).toEqual(['items', 'people']);
    expect(res.body.items).toHaveLength(3);
  });
});

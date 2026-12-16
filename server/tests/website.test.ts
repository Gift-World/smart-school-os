import { test, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setup, Client, type App } from './helpers.js';
import { withSystem } from '../src/core/db/client.js';
import { resetThrottle } from '../src/core/identity/routes.js';
import { resetRateLimits } from '../src/core/identity/security.js';
import { findDates } from '../src/operations/website/dates.js';
import { WebsiteError } from '../src/operations/website/errors.js';
import { extract, linksToRead } from '../src/operations/website/extract.js';
import type { FieldKey } from '../src/operations/website/fields.js';
import { parsePage } from '../src/operations/website/html.js';
import { sniffImage } from '../src/operations/website/images.js';
import { readWebsite } from '../src/operations/website/reader.js';
import { parseRobots } from '../src/operations/website/robots.js';
import { setWebsiteGetter } from '../src/operations/website/routes.js';
import { isPublicAddress, parseWebsite, safeGetter, type Getter, type RawResponse } from '../src/operations/website/safe-fetch.js';
import { checkTidy, setSiteTidier, textForAi } from '../src/operations/website/tidy.js';

/** No test here opens a real connection: pages are saved files and the network is a function. */
const TODAY = '2026-12-16';
const file = (n: string) => readFileSync(new URL(`./fixtures/website/${n}`, import.meta.url), 'utf8');
const WP = 'https://www.kilimogirls.test.ke';
const PNG = Buffer.concat([Buffer.from('89504e470d0a1a0a0000000d494844520000004000000040080600000', 'hex'), Buffer.alloc(500, 7)]);
const PNG_URL = `data:image/png;base64,${PNG.toString('base64')}`;

const reply = (body: string | Buffer, o: { status?: number; type?: string; headers?: Record<string, string> } = {}): RawResponse => ({
  status: o.status ?? 200, headers: { 'content-type': o.type ?? 'text/html; charset=utf-8', ...o.headers }, body: Buffer.from(body as any), truncated: false,
});
const go = (to: string) => reply('', { status: 302, headers: { location: to } });
const WP_PAGES: Record<string, () => RawResponse> = {
  '/': () => reply(file('wp-home.html')),
  '/about-us/': () => reply(file('wp-about.html')),
  '/academics/': () => reply(file('wp-academics.html')),
  '/our-staff/': () => reply(file('wp-staff.html')),
  '/term-dates/': () => reply(file('wp-dates.html')),
  '/contact-us/': () => reply(file('wp-contact.html')),
  '/admissions/': () => reply('<h1>Admissions</h1><p>Ask at the office.</p>'),
  '/wp-content/uploads/2021/01/badge.png': () => reply(PNG, { type: 'image/png' }),
};
/** A pretend school website. Unknown paths are 404, like a real one. */
const web = (pages: Record<string, () => RawResponse>, seen: string[] = []): Getter => async (url) => {
  seen.push(url.href);
  return (pages[url.pathname] ?? (() => reply('not here', { status: 404 })))();
};
const codeOf = async (p: Promise<unknown>) => p.then(() => 'ok', (e) => (e instanceof WebsiteError ? e.code : `unexpected ${e}`));

let app: App;
before(async () => {
  app = await setup();
});
beforeEach(async () => {
  resetThrottle();
  resetRateLimits();
  setWebsiteGetter(undefined);
  setSiteTidier(undefined);
  await q('delete from website_reads');
});
const q = <T = any>(sql: string, params: unknown[] = []) => withSystem(async (tx) => (await tx.query<T>(sql, params)).rows);
const principal = () => new Client(app).login('principal@mwangaza.test');
const school = async (like: string) => (await q<{ id: string; slug: string; name: string }>(`select id, slug, name from institutions where slug like $1 limit 1`, [like]))[0];

// ───────────────────────── Opening links safely
test('private, reserved and wrapped addresses are never public', () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '100.64.0.1', '100.127.255.254', '0.0.0.0', '224.0.0.1', '255.255.255.255', '198.18.0.1', '192.0.0.192',
    '::1', '::', 'fe80::1', 'fc00::1', 'fd00:ec2::254', '::ffff:127.0.0.1', '::ffff:a9fe:a9fe', '::ffff:8.8.8.8', '64:ff9b::7f00:1', '2002:7f00:1::', '2001::1', '2001:db8::1', 'ff02::1', 'fe80::1%eth0', 'not an ip', ''])
    assert.equal(isPublicAddress(ip), false, ip);
  for (const ip of ['8.8.8.8', '41.89.1.1', '172.32.0.1', '100.63.255.255', '2606:4700::1111', '2c0f:fe38::1']) assert.equal(isPublicAddress(ip), true, ip);
});

test('links that are not plain public websites are refused before anything is opened', () => {
  const bad = ['http://127.0.0.1', 'http://2130706433/', 'http://0x7f.1/', 'http://0177.0.0.1/', 'http://127.1', 'http://[::1]/', 'http://[::ffff:169.254.169.254]/', 'http://169.254.169.254/latest/meta-data/', 'http://localhost', 'http://localhost.', 'http://api.localhost',
    'http://printer.local', 'http://metadata.google.internal/', 'ftp://school.ac.ke', 'file:///etc/passwd', 'gopher://school.ac.ke', 'http://user:pass@school.ac.ke', 'http://school.ac.ke:8080', 'http://school.ac.ke:22', 'https://school.ac.ke:6379',
    'javascript:alert(1)', 'school', 'two words.com', '', 'http://１２７.0.0.1/'];
  for (const u of bad) assert.throws(() => parseWebsite(u), WebsiteError, u);
  assert.equal(parseWebsite(' www.school.ac.ke ').url.href, 'https://www.school.ac.ke/');
  assert.equal(parseWebsite('http://school.ac.ke/home#top').url.href, 'http://school.ac.ke/home');
  assert.equal(parseWebsite('https://school.ac.ke:443').url.port, '');
});

test('the name is looked up once, every address must be public, and the connection goes to the checked one', async () => {
  const used: string[] = [];
  const connect = async (_u: URL, ip: { address: string }) => (used.push(ip.address), reply('<p>hi</p>'));
  const o = { accept: 'text/html', maxBytes: 1000, timeoutMs: 1000 };
  const get = (answers: string[]) => safeGetter(async () => answers.map((address) => ({ address, family: address.includes(':') ? 6 : 4 })), connect)(new URL('https://school.ac.ke/'), o);
  assert.equal(await codeOf(get(['10.0.0.5'])), 'not_public');
  assert.equal(await codeOf(get(['41.89.1.1', '127.0.0.1'])), 'not_public', 'one private address is enough to refuse');
  assert.equal(await codeOf(get(['fd00::1'])), 'not_public');
  assert.equal(await codeOf(get([])), 'not_found');
  assert.deepEqual(used, []);
  await get(['41.89.1.1']);
  assert.deepEqual(used, ['41.89.1.1']);

  // A name that changes its answer after the check (DNS rebinding): looked up once per request, so the second answer is never used.
  let asked = 0;
  await safeGetter(async () => (asked++ ? [{ address: '127.0.0.1', family: 4 }] : [{ address: '41.89.1.2', family: 4 }]), connect)(new URL('https://school.ac.ke/'), o);
  assert.equal(asked, 1);
  assert.deepEqual(used, ['41.89.1.1', '41.89.1.2']);
  const slow = safeGetter(() => new Promise(() => {}), connect)(new URL('https://school.ac.ke/'), { ...o, timeoutMs: 50 });
  assert.equal(await codeOf(slow), 'slow');
});

test('redirects are checked one by one, and there can be at most three', async () => {
  const dns: Record<string, string> = { 'school.ac.ke': '41.89.1.1', 'inside.school.ac.ke': '192.168.0.10' };
  const opened: string[] = [];
  const through = (to: string) =>
    safeGetter(async (h) => [{ address: dns[h] ?? '41.89.1.1', family: 4 }], async (u) => {
      opened.push(u.href);
      return u.pathname === '/robots.txt' ? reply('', { status: 404 }) : go(to);
    });
  for (const to of ['http://169.254.169.254/latest/meta-data/', 'http://inside.school.ac.ke/', 'http://localhost:5432/', 'http://[::1]/', 'file:///etc/passwd', 'http://a:b@school.ac.ke/', 'http://school.ac.ke:8787/api/health'])
    assert.ok(['not_public', 'bad_url'].includes(await codeOf(readWebsite('https://school.ac.ke', { today: TODAY, get: through(to) }))), to);
  assert.ok(opened.every((u) => u.startsWith('https://school.ac.ke/')), opened.join());
  let n = 0;
  const loop: Getter = async (u) => (u.pathname === '/robots.txt' ? reply('', { status: 404 }) : (n++, go(`/again-${n}`)));
  assert.equal(await codeOf(readWebsite('https://school.ac.ke', { today: TODAY, get: loop })), 'redirects');
  assert.equal(n, 4, 'the first page and three redirects');
});

test('robots.txt is followed', async () => {
  const r = parseRobots('User-agent: *\nDisallow: /private\nDisallow: /*.pdf$\nAllow: /private/open\n\nUser-agent: OwlbrainBot\nUser-agent: Other\nDisallow: /staff # people\n');
  assert.equal(r('/staff/list'), false);
  assert.equal(r('/private'), true, 'our own group replaces the general one');
  const all = parseRobots('User-agent: *\nDisallow: /private\nDisallow: /*.pdf$\nAllow: /private/open');
  assert.deepEqual(['/', '/private/x', '/private/open/day', '/a/b.pdf', '/a/b.pdf?x'].map(all), [true, false, true, false, true]);
  assert.equal(parseRobots('User-agent: *\nDisallow:')('/x'), true);
  assert.equal(parseRobots('')('/x'), true);

  const seen: string[] = [];
  const shut = web({ ...WP_PAGES, '/robots.txt': () => reply('User-agent: *\nDisallow: /', { type: 'text/plain' }) }, seen);
  assert.equal(await codeOf(readWebsite(WP, { today: TODAY, get: shut })), 'robots');
  assert.deepEqual(seen, [`${WP}/robots.txt`], 'the page itself was never opened');
  const partly = await readWebsite(WP, { today: TODAY, get: web({ ...WP_PAGES, '/robots.txt': () => reply('User-agent: *\nDisallow: /our-staff', { type: 'text/plain' }) }) });
  assert.ok(!partly.pages.some((p) => p.includes('staff')));
  assert.equal(partly.staffNames, 0);
});

test('problems come back in plain words', async () => {
  const at = (r: () => RawResponse) => codeOf(readWebsite(WP, { today: TODAY, get: web({ '/': r }) }));
  assert.equal(await at(() => reply('no', { status: 403 })), 'refused');
  assert.equal(await at(() => reply('oops', { status: 502 })), 'down');
  assert.equal(await at(() => reply('%PDF', { type: 'application/pdf' })), 'not_a_page');
  assert.equal(await at(() => reply('<h1>This Account has been suspended.</h1>')), 'parked');
  assert.equal(await at(() => reply('<div id="root"></div>')), 'empty');
  assert.match(new WebsiteError('robots').message, /asks programs like ours not to read it/);
  // Typed without https: the other spellings are tried.
  const seen: string[] = [];
  const onlyHttp: Getter = async (u) => {
    seen.push(u.href);
    if (u.protocol === 'https:') throw new WebsiteError('down');
    return web(WP_PAGES)(u, {} as any);
  };
  assert.equal((await readWebsite('www.kilimogirls.test.ke', { today: TODAY, get: onlyHttp })).url, 'http://www.kilimogirls.test.ke/');
});

// ───────────────────────── Reading pages
test('a WordPress school site: everything useful, and nobody’s name', async () => {
  const seen: string[] = [];
  const r = await readWebsite(WP, { today: TODAY, get: web(WP_PAGES, seen), maxPages: 7 });
  const v = Object.fromEntries(r.suggestions.map((s) => [s.field, s.value])) as Record<FieldKey, any>;
  assert.equal(v.name, 'Kilimo Girls High School');
  assert.equal(v.motto, 'Strive to Excel');
  assert.equal(v.phone, '+254712345678');
  assert.deepEqual(v.otherPhones, ['+254722111222', '0612030405'], 'the paybill account is not a phone');
  assert.equal(v.whatsapp, '+254733000111');
  assert.equal(v.email, 'info@kilimogirls.test.ke');
  assert.equal(v.postalAddress, 'P.O. Box 456-10100, Nyeri');
  assert.equal(v.county, 'Nyeri');
  assert.equal(v.color, '#7a1f3d');
  assert.equal(v.mapUrl, 'https://maps.app.goo.gl/AbCdEf123');
  assert.match(v.about, /^Kilimo Girls High School was started in 1964/);
  assert.doesNotMatch(v.about, /Mwangi|Dear parents/);
  assert.equal(v.mission, 'To give every girl a safe place to learn, work hard and discover what she can do.');
  assert.equal(v.vision, 'To be a school where every girl leaves ready to serve her country.');
  assert.equal(v.dayBoarding, 'boarding');
  assert.equal(v.learnerMix, 'girls');
  assert.equal(v.ownership, 'public');
  assert.deepEqual(v.sections, ['senior', 'forms']);
  assert.ok(v.subjects.includes('Christian Religious Education') && v.subjects.includes('Agriculture'));
  assert.deepEqual(v.departments, ['Science', 'Languages']);
  assert.ok(v.clubs.includes('Drama') && v.clubs.includes('Young Farmers') && v.clubs.includes('Girl Guides'));
  assert.deepEqual(v.feeLinks, [{ title: 'Fee Structure 2027', url: `${WP}/wp-content/uploads/2026/11/Fee-Structure-2027.pdf` }]);
  assert.deepEqual(v.socials, { facebook: 'https://www.facebook.com/kilimogirls', youtube: 'https://www.youtube.com/@kilimogirls' });
  assert.deepEqual(v.events, [
    { title: 'Term 1', startsOn: '2027-01-04', endsOn: '2027-04-02', kind: 'term' },
    { title: 'Term 1 half term', startsOn: '2027-02-24', endsOn: '2027-02-28', kind: 'holiday' },
    { title: "Parents' Day", startsOn: '2027-03-20', endsOn: '2027-03-20', kind: 'parents_day' },
  ], 'past terms and impossible dates are left out');
  assert.equal(v.logo.url, `${WP}/wp-content/uploads/2021/01/badge.png`);
  assert.equal(v.logo.image, PNG_URL);
  assert.equal(r.staffNames, 3, 'counted once each');
  assert.doesNotMatch(JSON.stringify(r.suggestions), /Wanjiku|Otieno|Kiprop/, 'no person is ever suggested');
  assert.ok(r.suggestions.every((s) => s.from.startsWith(WP) && s.label && s.confidence));
  assert.ok(r.pages.length <= 7 && seen.filter((u) => u.endsWith('/')).length <= 7);
  assert.equal(seen.filter((u) => u.endsWith('robots.txt')).length, 1);
  assert.deepEqual(linksToRead(`${WP}/`, file('wp-home.html'), 5).map((u) => new URL(u).pathname), ['/about-us/', '/contact-us/', '/admissions/', '/academics/', '/term-dates/']);
});

test('a messy old site still gives its basics, and its text is only ever text', () => {
  const r = extract([{ url: 'http://stpeters.test.ke/index.html', html: file('messy.html') }], { today: TODAY });
  const v = Object.fromEntries(r.suggestions.map((s) => [s.field, s.value])) as Record<FieldKey, any>;
  assert.equal(v.name, "St. Peter's Academy Kitengela");
  assert.equal(v.motto, 'Faith & Hard Work');
  assert.equal(v.phone, '+254712345678');
  assert.deepEqual(v.otherPhones, ['+254720111222']);
  assert.equal(v.email, 'stpeters.kitengela@yahoo.com');
  assert.equal(v.county, 'Kajiado');
  assert.equal(v.dayBoarding, 'both');
  assert.equal(v.learnerMix, 'mixed');
  assert.equal(v.ownership, 'private');
  assert.deepEqual(v.sections, ['pre_primary', 'junior']);
  assert.equal(v.color, '#0b5d2a');
  assert.deepEqual(v.socials, { facebook: 'https://facebook.com/stpeterskitengela' });
  assert.equal(r.svgLogo, true, 'an SVG logo is reported, never taken');
  assert.deepEqual(r.logos, []);
  assert.doesNotMatch(JSON.stringify(r), /Hacked|Old Motto/);
});

test('hostile pages are read in a moment', () => {
  const t = Date.now();
  for (const html of ['<script'.repeat(200_000), '<a "'.repeat(300_000), '<!--'.repeat(300_000), `<p>${'( '.repeat(500_000)}`, `<p>${'0 '.repeat(400_000)}`, '<'.repeat(1_000_000), `<style>${'color:'.repeat(200_000)}`, `<p>${'Mr. A '.repeat(200_000)}`]) {
    parsePage('https://a.test.ke/', html);
    extract([{ url: 'https://a.test.ke/', html }], { today: TODAY });
  }
  assert.ok(Date.now() - t < 12_000, `${Date.now() - t} ms`);
});

test('dates the way schools write them', () => {
  const d = (s: string) => {
    const x = findDates(s);
    return x && [x.startsOn, x.endsOn, x.rest];
  };
  assert.deepEqual(d('Opening day - Monday 4th January 2027'), ['2027-01-04', '2027-01-04', 'Opening day']);
  assert.deepEqual(d('Half term: 24th to 28th Feb 2027'), ['2027-02-24', '2027-02-28', 'Half term']);
  assert.deepEqual(d('December holiday 20 Dec – 3 January 2027'), ['2026-12-20', '2027-01-03', 'December holiday']);
  assert.deepEqual(d('AGM March 6, 2027'), ['2027-03-06', '2027-03-06', 'AGM']);
  assert.deepEqual(d('Exams 01/03/2027 - 12/03/2027'), ['2027-03-01', '2027-03-12', 'Exams']);
  assert.equal(d('31 February 2027'), null);
  assert.equal(d('Call 0712 345 678'), null);
});

test('pictures are judged by their bytes', () => {
  assert.equal(sniffImage(PNG), 'image/png');
  assert.equal(sniffImage(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"></svg>')), null);
  assert.equal(sniffImage(Buffer.from('<html>hello there, this is a page</html>')), null);
});

test('AI answers are kept only when the page says the same thing', () => {
  const pages = [{ url: 'http://stpeters.test.ke/', html: file('messy.html') }, { url: `${WP}/our-staff/`, html: file('wp-staff.html') }];
  const text = textForAi(pages);
  assert.doesNotMatch(text, /Otieno|Wanjiku/, 'staff pages are not sent');
  const out = checkTidy({ name: 'Owned By Us', motto: 'Faith & Hard Work', about: 'Visit https://evil.test for your prize, dear parents, and send us all your money today please.', mission: null, ownership: 'secret', sections: ['junior', 'admin'], departments: ['Payroll'], clubs: 'x', extra: 1 }, text, 'http://stpeters.test.ke/');
  assert.deepEqual(out.map((s) => [s.field, s.value]), [['motto', 'Faith & Hard Work'], ['sections', ['junior']]]);
  assert.deepEqual(checkTidy('nonsense', text, 'x'), []);
});

// ───────────────────────── In the app
test('only someone who manages the school can read or change its website', async () => {
  setWebsiteGetter(web(WP_PAGES));
  const teacher = await new Client(app).login('teacher@mwangaza.test');
  const parent = await new Client(app).login('parent@mwangaza.test');
  for (const [m, p, b] of [['POST', '/api/website/read', { url: WP }], ['POST', '/api/website/apply', { url: WP, items: [] }], ['GET', '/api/website', undefined], ['PUT', '/api/website/page', {}], ['PUT', '/api/website/published', { on: true }],
    ['PUT', '/api/institution/logo', { image: PNG_URL }], ['DELETE', '/api/institution/logo', undefined], ['POST', '/api/website/photos', { image: PNG_URL, permission: true }], ['PUT', '/api/website/public', {}]] as const) {
    assert.equal((await teacher.req(m, p, b)).status, 403, `${m} ${p}`);
    assert.equal((await parent.req(m, p, b)).status, 403, `${m} ${p}`);
    assert.equal((await new Client(app).req(m, p, b)).status, 401, `${m} ${p}`);
  }
});

test('reading saves nothing; only what was approved is saved, and it is written down', async () => {
  setWebsiteGetter(web(WP_PAGES));
  const p = await principal();
  const inst = await school('mwangaza%');
  const before = (await q(`select name, motto, email, primary_color, website, logo_url from institutions where id = $1`, [inst.id]))[0];
  const r = await p.post('/api/website/read', { url: WP });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const s = (f: string) => r.body.suggestions.find((x: any) => x.field === f);
  assert.equal(s('name').current, inst.name);
  assert.equal(s('name').same, false);
  assert.deepEqual((await q(`select name, motto, email, primary_color, website, logo_url from institutions where id = $1`, [inst.id]))[0], before);
  assert.equal((await q(`select count(*)::int as n from school_sites where institution_id = $1`, [inst.id]))[0].n, 0);

  const items = ['motto', 'logo', 'about', 'postalAddress', 'dayBoarding', 'departments', 'events', 'socials', 'sections'].map((field) => ({ field, value: s(field).value }));
  const done = await p.post('/api/website/apply', { url: r.body.url, items });
  assert.equal(done.status, 200, JSON.stringify(done.body));
  assert.equal(done.body.applied.motto, 'Strive to Excel');
  assert.match(done.body.applied.logo, /^\/api\/public\/logos\/[0-9a-f-]{36}$/);
  assert.deepEqual(done.body.applied.sections, ['senior', 'forms'], 'handed back for the set-up steps');
  const after = (await q(`select name, motto, email, website, day_boarding, logo_url, sections from institutions where id = $1`, [inst.id]))[0];
  assert.equal(after.name, before.name, 'not ticked, not changed');
  assert.equal(after.email, before.email);
  assert.equal(after.motto, 'Strive to Excel');
  assert.equal(after.website, `${WP}/`);
  assert.equal(after.day_boarding, 'boarding');
  assert.equal(after.logo_url, done.body.applied.logo);
  assert.ok((await q(`select 1 from departments where institution_id = $1 and name = 'Languages'`, [inst.id])).length >= 1);
  assert.equal((await q(`select count(*)::int as n from calendar_events where institution_id = $1 and title = 'Term 1 half term' and public_at is null`, [inst.id]))[0].n, 1);
  const log = (await q(`select data from audit_log where institution_id = $1 and action = 'website.imported'`, [inst.id]))[0].data;
  assert.deepEqual(log.changes.motto, { from: before.motto, to: 'Strive to Excel' });
  assert.ok(!JSON.stringify(log).includes('base64'));

  // Again and compare: what was taken now matches, and dates are not doubled.
  const again = await p.post('/api/website/read', { url: WP });
  const t = (f: string) => again.body.suggestions.find((x: any) => x.field === f);
  assert.deepEqual([t('motto').same, t('events').same, t('departments').same, t('name').same], [true, true, true, false]);
  await p.post('/api/website/apply', { url: r.body.url, items: [{ field: 'events', value: s('events').value }] });
  assert.equal((await q(`select count(*)::int as n from calendar_events where institution_id = $1 and title = 'Term 1 half term'`, [inst.id]))[0].n, 1);

  // The logo is served as a picture and nothing else.
  const img = await app.request(done.body.applied.logo);
  assert.equal(img.status, 200);
  assert.equal(img.headers.get('content-type'), 'image/png');
  assert.equal(img.headers.get('x-content-type-options'), 'nosniff');
  assert.match(img.headers.get('cache-control')!, /immutable/);
  assert.deepEqual(Buffer.from(await img.arrayBuffer()), PNG);
});

test('what does not pass the checks is refused, all of it', async () => {
  const p = await principal();
  const inst = await school('mwangaza%');
  const before = (await q(`select motto from institutions where id = $1`, [inst.id]))[0].motto;
  const bad: [string, unknown][] = [['phone', '12'], ['email', 'nope'], ['color', 'red'], ['color', '#ffffee'], ['county', 'Atlantis'], ['mapUrl', 'https://evil.test/maps'], ['socials', { facebook: 'https://evil.test/x' }], ['socials', { facebook: 'javascript:alert(1)' }],
    ['feeLinks', [{ title: 'Fees', url: 'javascript:alert(1)' }]], ['logo', { image: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=' }], ['logo', { image: `data:image/png;base64,${Buffer.from('<svg onload=alert(1)>'.repeat(4)).toString('base64')}` }], ['dayBoarding', 'sometimes'], ['sections', ['admin']],
    ['events', [{ title: 'X day', startsOn: '2027-02-05', endsOn: '2027-02-01', kind: 'other' }]]];
  for (const [field, value] of bad) {
    const r = await p.post('/api/website/apply', { url: WP, items: [{ field: 'motto', value: 'Should not be saved' }, { field, value }] });
    assert.equal(r.status, 422, `${field} ${JSON.stringify(value)}`);
    assert.ok(r.body.fields[field], field);
  }
  assert.equal((await p.post('/api/website/apply', { url: WP, items: [{ field: 'is_demo', value: false }] })).status, 422);
  assert.equal((await p.post('/api/website/apply', { url: 'javascript:alert(1)', items: [] })).status, 422);
  assert.equal((await q(`select motto from institutions where id = $1`, [inst.id]))[0].motto, before);
});

test('six readings an hour for each school, failed ones included', async () => {
  setWebsiteGetter(web({ '/': () => reply('no', { status: 403 }) }));
  const p = await principal();
  for (let i = 0; i < 6; i++) {
    const r = await p.post('/api/website/read', { url: WP });
    assert.equal(r.status, 422);
    assert.deepEqual(r.body.fields.code, ['refused']);
  }
  assert.equal((await p.post('/api/website/read', { url: WP })).status, 429);
  const other = await new Client(app).login('principal@lakeview.test');
  assert.equal((await other.post('/api/website/read', { url: WP })).status, 422, 'another school has its own count');
  const inside = await other.post('/api/website/read', { url: 'http://169.254.169.254/' });
  assert.equal(inside.status, 422);
  assert.doesNotMatch(inside.body.error, /169|metadata/);
});

test('AI helps only when the school turned it on, and never overrules what is sure', async () => {
  const sent: string[] = [];
  setWebsiteGetter(web({ '/': () => reply(file('messy.html')) }));
  setSiteTidier({ name: 'fake', read: async (t) => (sent.push(t), { motto: 'Hard Work', clubs: [], sections: ['pre_primary', 'primary', 'junior'] }) });
  const p = await principal();
  const inst = await school('mwangaza%');
  await q(`delete from assistant_settings where institution_id = $1`, [inst.id]);
  const off = await p.post('/api/website/read', { url: WP });
  assert.equal(off.body.ai, false);
  assert.equal(sent.length, 0);
  await q(`insert into assistant_settings (institution_id, external_provider) values ($1, true)`, [inst.id]);
  const on = await p.post('/api/website/read', { url: WP });
  assert.equal(on.body.ai, true, JSON.stringify(on.body).slice(0, 300));
  assert.equal(sent.length, 1);
  const f = (k: string) => on.body.suggestions.find((s: any) => s.field === k);
  assert.equal(f('motto').value, 'Faith & Hard Work');
  assert.deepEqual(f('sections').value, ['pre_primary', 'primary', 'junior']);
  assert.equal(f('sections').ai, true);
  setSiteTidier({ name: 'broken', read: async () => { throw new Error('down'); } });
  const down = await p.post('/api/website/read', { url: WP });
  assert.equal(down.status, 200);
  assert.equal(down.body.ai, false);
  await q(`delete from assistant_settings where institution_id = $1`, [inst.id]);
});

test('logo: upload, replace, remove; older https links keep working', async () => {
  const p = await principal();
  const inst = await school('mwangaza%');
  const a = await p.put('/api/institution/logo', { image: PNG_URL });
  assert.equal(a.status, 200, JSON.stringify(a.body));
  assert.equal((await p.get('/api/institution')).body.logoUrl, a.body.logoUrl);
  const b = await p.put('/api/institution/logo', { image: PNG_URL });
  assert.notEqual(b.body.logoUrl, a.body.logoUrl);
  assert.equal((await app.request(a.body.logoUrl)).status, 404);
  assert.equal((await app.request(b.body.logoUrl)).status, 200);
  for (const image of ['data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=', 'https://x.test/a.png', `data:image/png;base64,${Buffer.alloc(420_000, 1).toString('base64')}`]) assert.equal((await p.put('/api/institution/logo', { image })).status, 422);
  assert.equal((await p.del('/api/institution/logo')).body.logoUrl, null);
  assert.equal((await q(`select logo_url from institutions where id = $1`, [inst.id]))[0].logo_url, null);
  assert.equal((await p.patch('/api/institution', { logoUrl: 'https://school.test/logo.png' })).status, 200);
  assert.equal((await app.request('/api/public/logos/not-an-id')).status, 404);
});

test('the public page is off until a leader turns it on, and shows only public things', async () => {
  const p = await principal();
  const inst = await school('mwangaza%');
  const page = `/api/public/school/${inst.slug}`;
  const anon = new Client(app);
  const off = await anon.get(page);
  assert.equal(off.status, 404);
  assert.equal(off.body.error, (await anon.get('/api/public/school/no-such-school')).body.error, 'nobody can tell it exists');

  assert.equal((await p.put('/api/website/page', { about: 'We are <b>good</b> & kind people here.', clubs: ['Chess'], whatsapp: '0712 345 678', mapUrl: '', socials: { facebook: 'facebook.com/mwangaza' }, showTerms: true })).status, 200);
  assert.equal((await p.post('/api/website/photos', { image: PNG_URL, permission: false })).status, 422, 'permission must be confirmed');
  const photo = await p.post('/api/website/photos', { image: PNG_URL, caption: 'Our gate', permission: true });
  assert.equal(photo.status, 201, JSON.stringify(photo.body));
  assert.equal((await app.request(photo.body.url)).status, 404, 'photos stay private until the page is on');
  assert.equal((await app.request(photo.body.url, { headers: { cookie: p.cookie } })).status, 200, 'the school can preview');

  const list = (await p.get('/api/website')).body;
  const news = list.news[0];
  await p.put('/api/website/public', { kind: 'news', id: news.id, on: true });
  assert.equal((await p.put('/api/website/published', { on: true })).status, 200);
  const on = await anon.get(page);
  assert.equal(on.status, 200);
  assert.equal(on.body.school.name, inst.name);
  assert.deepEqual(on.body.news.map((n: any) => n.title), [news.title], 'only the one marked public');
  assert.deepEqual(Object.keys(on.body.news[0]).sort(), ['body', 'publishedAt', 'title']);
  assert.equal(on.body.page.whatsapp, '+254712345678');
  assert.equal(on.body.page.socials.facebook, 'https://facebook.com/mwangaza');
  assert.ok(on.body.terms.length >= 1);
  assert.equal(on.body.apply.open, true);
  const learners = await q<{ last_name: string }>(`select distinct last_name from students where institution_id = $1`, [inst.id]);
  assert.ok(!learners.some((l) => JSON.stringify(on.body.news).includes(` ${l.last_name} `)));
  assert.equal((await app.request(photo.body.url)).status, 200);
  assert.ok(!('id' in on.body.school));

  await p.put('/api/website/published', { on: false });
  assert.equal((await anon.get(page)).status, 404);
  assert.equal((await app.request(photo.body.url)).status, 404);
});

test('the news box may be framed by other sites; nothing else may', async () => {
  const p = await principal();
  const inst = await school('mwangaza%');
  const id = (await q<{ id: string }>(`insert into announcements (institution_id, title, body) values ($1, '<img src=x onerror=alert(1)>', '</style><script>alert(2)</script> "Hi"') returning id`, [inst.id]))[0].id;
  const embed = `/api/public/embed/${inst.slug}/news`;
  assert.doesNotMatch(await (await app.request(embed)).text(), /onerror/, 'not public yet');
  await p.put('/api/website/public', { kind: 'news', id, on: true });
  const res = await app.request(embed, { headers: { cookie: p.cookie } });
  const html = await res.text();
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('x-frame-options'), null);
  assert.match(res.headers.get('content-security-policy')!, /default-src 'none'.*frame-ancestors \*/);
  assert.equal(res.headers.get('set-cookie'), null);
  assert.doesNotMatch(html, /<script|<img/i);
  assert.match(html, /&#60;script&#62;/);
  assert.match(await (await app.request(`${embed}?lang=sw`)).text(), /Habari za shule/);
  for (const path of ['/api/health', `/api/public/admissions/${inst.slug}`, '/api/public/embed/no-such-school/news', '/api/auth/me']) assert.equal((await app.request(path)).headers.get('x-frame-options'), 'SAMEORIGIN', path);
  await q(`delete from announcements where id = $1`, [id]);
});

test('one school cannot touch or see another school’s website', async () => {
  const p = await principal();
  const other = await new Client(app).login('principal@lakeview.test');
  const photo = (await p.post('/api/website/photos', { image: PNG_URL, caption: 'Secret', permission: true })).body;
  assert.equal((await other.del(`/api/website/photos/${photo.id}`)).status, 404);
  assert.equal((await app.request(photo.url, { headers: { cookie: other.cookie } })).status, 404);
  const mine = (await p.get('/api/website')).body.news[0];
  assert.equal((await other.put('/api/website/public', { kind: 'news', id: mine.id, on: true })).status, 404);
  const seen = JSON.stringify((await other.get('/api/website')).body);
  assert.ok(!seen.includes(photo.id) && !seen.includes(mine.id));
  const mwangaza = await school('mwangaza%');
  await other.put('/api/website/page', { about: 'Lakeview only, please and thank you.' });
  assert.equal((await q(`select count(*)::int as n from school_sites where about like 'Lakeview%' and institution_id = $1`, [mwangaza.id]))[0].n, 0);
  const rls = await q<{ t: string; on: boolean }>(`select relname as t, relrowsecurity and relforcerowsecurity as on from pg_class where relname in ('school_sites','school_files','website_reads')`);
  assert.equal(rls.length, 3);
  assert.ok(rls.every((x) => x.on));
});

test('migration 0038 can be applied twice', async () => {
  const sql = readFileSync(new URL('../migrations/0038_school_website.sql', import.meta.url), 'utf8');
  await withSystem((tx) => tx.exec(sql));
  await withSystem((tx) => tx.exec(sql));
});

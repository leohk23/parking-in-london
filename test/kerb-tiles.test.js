import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as KERB from '../scripts/build-kerb-tiles.mjs';
import { decode, parseTraffweb, traffwebElement, simplify, tileFile, buildKerbTiles } from '../scripts/build-kerb-tiles.mjs';
import { STEP } from '../scripts/build-osm-tiles.mjs';
import { decodeTile, fetchKerbside, kerbPart, KERB_LAYERS } from '../src/sources/kerbside.js';
import { parseZones, ZONE_LAYERS } from '../src/sources/council-zones.js';
import { evaluateOption } from '../src/evaluate.js';
import { londonClock } from '../src/schedule.js';

// Monday 14:00 BST.
const monday = londonClock(new Date('2026-10-19T13:00:00Z'));
const summary = (text, type) => evaluateOption({ kind: 'kerb', parts: [kerbPart(text, type)], notes: [] }, monday, 120).results[0].summary;

// As TraffWeb's map service returns them: GML in British National Grid.
const gml = `<wfs:FeatureCollection>
  <gml:featureMember><ms:ordersl>
    <ms:msGeometry><gml:LineString srsName="EPSG:27700"><gml:posList srsDimension="2">544400.0 186600.0 544420.0 186600.0 </gml:posList></gml:LineString></ms:msGeometry>
    <ms:order_type>Residents&amp;#039; Parking</ms:order_type>
    <ms:restriction>Residents&amp;#039; Permit Holders Only Mon-Sat 8am-6.30pm</ms:restriction>
    <ms:order_id>51</ms:order_id>
  </ms:ordersl></gml:featureMember>
  <gml:featureMember><ms:ordersl>
    <ms:msGeometry><gml:LineString srsName="EPSG:27700"><gml:posList srsDimension="2">544400.0 186610.0 544420.0 186610.0 </gml:posList></gml:LineString></ms:msGeometry>
    <ms:order_type>Cycle Hangar</ms:order_type>
    <ms:restriction>Cycle Hanger</ms:restriction>
  </ms:ordersl></gml:featureMember>
</wfs:FeatureCollection>`;

test('TraffWeb restrictions: decoded, converted to GPS and filtered', () => {
  assert.equal(decode('Residents&amp;#039;  Parking'), "Residents' Parking");
  const [bay, hangar] = parseTraffweb(gml, 'ordersl');
  assert.equal(bay.props.restriction, "Residents' Permit Holders Only Mon-Sat 8am-6.30pm");
  // In Ilford.
  const [[lat, lon]] = bay.lines[0];
  assert.ok(Math.abs(lat - 51.5598) < 0.0001 && Math.abs(lon - 0.0817) < 0.0001, `${lat},${lon}`);
  assert.equal(traffwebElement('redbridge', hangar), null);
  assert.deepEqual(Object.keys(traffwebElement('redbridge', bay)), ['t', 'y', 'r', 'g']);
});

test('tiles: shapes simplified, wordings kept once, and decoded back', () => {
  // A straight kerb traced with extra points, and a bay.
  const line = [[51.5, -0.1], [51.50001, -0.1], [51.50002, -0.1], [51.5003, -0.1]];
  assert.deepEqual(simplify(line), [[51.5, -0.1], [51.5003, -0.1]]);
  const elements = [
    { t: 'enfield', y: 'No Waiting', r: 'No Waiting At Any Time', g: [line] },
    { t: 'enfield', y: 'No Waiting', r: 'No Waiting At Any Time', g: [[[51.501, -0.1], [51.5012, -0.1]]] },
    { t: 'enfield', y: 'Disabled Parking', r: 'Disabled Badge Holders Only', p: [[[51.5, -0.1], [51.5, -0.0999], [51.5001, -0.0999], [51.5, -0.1]]] },
  ];
  const tiles = buildKerbTiles(elements);
  assert.equal(tiles.size, 1);
  const file = tileFile([...tiles.values()][0]);
  assert.equal(file.w.length, 2);
  const back = decodeTile(JSON.parse(JSON.stringify(file)));
  assert.deepEqual(back[0], { t: 'enfield', i: 0, y: 'No Waiting', r: 'No Waiting At Any Time', g: [[[51.5, -0.1], [51.5003, -0.1]]] });
  assert.equal(back[2].p[0].length, 4);
});

test('kerbside tiles are read for councils near the search only', async () => {
  const tiles = buildKerbTiles([{ t: 'enfield', y: 'No Waiting', r: 'No Waiting Mon-Fri 11am-12pm', g: [[[51.6135, -0.1065], [51.614, -0.1065]]] }]);
  const files = new Map([
    ['index.json', { updated: '2026-10-19', step: STEP, bbox: [51.5, -0.5, 51.7, 0.3], tiles: [...tiles.keys()] }],
    ...[...tiles].map(([key, els]) => [`${key}.json`, tileFile(els)]),
  ]);
  const asked = [];
  const fetchImpl = async (url) => {
    asked.push(url);
    const file = files.get(url.split('/').pop().split('?')[0]);
    return file ? { ok: true, json: async () => file } : { ok: false, status: 404 };
  };
  const layers = KERB_LAYERS.filter((l) => l.tiled);
  const palmersGreen = [51.611, -0.11, 51.617, -0.102];
  const { options } = await fetchKerbside(palmersGreen, { fetchImpl, layers, tilesBase: 'https://site/kerb/' });
  assert.equal(options.length, 1);
  assert.equal(options[0].subtitle, 'No Waiting · Enfield');
  assert.deepEqual(options[0].lines, [[[51.6135, -0.1065], [51.614, -0.1065]]]);

  const sutton = await fetchKerbside([51.36, -0.2, 51.37, -0.19], { fetchImpl, layers });
  assert.equal(sutton.skipped, true);
  assert.equal(asked.length, 2);
});

test('kerbside wordings from the TraffWeb councils', () => {
  assert.equal(summary("Residents' Permit Holders Only Event Day Only 12pm-9pm", "Residents' Parking"), 'Free except on event days: check the signs');
  assert.equal(summary('Unrestricted Bay', 'Unrestricted Bay'), 'Free');
  assert.equal(summary('Resident Permit Holders Only Zone CH1 Mon-Fri 8.30am-5.30pm', 'Resident Permit Holders'), 'Permit holders only until 17:30, then free');
  assert.equal(summary('CPZ Parking Places M-Sat excl Bank Hols 8am-6.30pm', 'CPZ Permit Parking Places'), 'Permit holders only until 18:30, then free');
  assert.equal(summary('Off-Street Disabled Blue Badge Holders Only', ''), 'Blue Badge holders only');
  assert.equal(summary('Red Route Exemption Area For Taxis 6pm-6am', ''), 'No stopping (red route)');
  assert.equal(summary('Taxi Rank 4pm-11.59pm and midnight-6am', 'PROHIBITION of STOPPING'), 'Free until 16:00, then taxis only');
  assert.equal(summary('Limited Waiting Mon-Sat 8am-7pm 20mins No return within 40mins', 'Limited Waiting'), 'Free for up to 20mins until 19:00, then free');
  assert.equal(
    summary('Payment Parking (TC2) Mon-Fri 8.30am-5.30pm Max stay 4hrs No return within 2hrs/Permit Holders Only Zone WB Mon-Fri 8.30am-5.30pm', 'Pay and Display/ Permit Holder Bay'),
    'Pay to park until 17:30, then free',
  );
});

const feature = (properties) => ({ properties, geometry: { type: 'Polygon', coordinates: [[[-0.1, 51.6], [-0.09, 51.6], [-0.09, 51.61], [-0.1, 51.6]]] } });

test('Harrow and Enfield zones, copied from the councils', () => {
  const [d] = parseZones({ features: [feature({ zone: 'D', area: 'Harrow Town Centre', hours: '8:30am - 6:30pm Mon - Sat' })] }, ZONE_LAYERS.find((l) => l.id === 'harrow'));
  assert.equal(d.subtitle, 'Harrow Town Centre · Harrow controlled parking zone');
  const enfield = ZONE_LAYERS.find((l) => l.id === 'enfield');
  const [grange, spurs] = parseZones(
    { features: [feature({ area: 'GRANGE PARK CPZ', hours: 'Mon - Fri 10 - 11 am' }), feature({ zone: 'SE', area: 'Spurs Event Day C.P.Z.', hours: '' })] },
    enfield,
  );
  assert.equal(grange.title, 'Grange Park');
  assert.equal(evaluateOption(grange, monday, 60).results[0].summary, 'Free until Tue 10:00, then pay or permit');
  assert.equal(spurs.title, 'Zone SE');
  assert.equal(spurs.subtitle, 'Spurs Event Day · Enfield controlled parking zone');
  assert.equal(spurs.parts[0].otherwise.label, 'Free except on event days: check the signs');
});

test('wordings from the inner London councils', () => {
  assert.equal(summary('Paid Parking Only Mon-Sat 8.30am-6.30pm Max Stay 2hrs No Return Within 1hr', 'Paid Parking Only'), 'Pay to park until 18:30, then free');
  const emirates = kerbPart('Zone G Permit Holders Mon-Fri 8.30am-6.30pm and Emirates Stadium events', 'Permit Bay');
  assert.equal(summary('Zone G Permit Holders Mon-Fri 8.30am-6.30pm and Emirates Stadium events', 'Permit Bay'), 'Permit holders only until 18:30, then free');
  assert.deepEqual(emirates.notes, ['Also controlled during Emirates Stadium events: check the signs.']);
  assert.match(kerbPart("Resident Permit Holders Mon-Fri excl Bank Hols 8.30am-6.30pm and Sat-Sun incl Bank Hols 8.30am-6.30pm when test matches are held at Lord's Cricket Ground", 'Resident Bay').notes[0], /^Also Sat-Sun incl Bank Hols 8.30am-6.30pm when test matches/);
  assert.equal(summary('School Keep Clear Mon-Fri 8am-9.30am and 2.30pm-4.30pm', 'School Keep Clear'), 'Free until 14:30, then no stopping (school or crossing markings)');
  assert.equal(summary('Disabled Bay - blue badge holders only 4 hours max stay Mon-Fri 8.30am-6.30pm no max stay outside these times', 'Disabled Blue Badge'), 'Blue Badge holders only');
  assert.equal(summary('RP 9 Mon-Sat 8.30am-10pm and Sun 4pm-10pm', 'RP 9'), 'Permit holders only until 22:00, then free');
  assert.equal(summary('4hr Chargeable or Zone G Permit Mon-Fri 8.30am-6.30pm', 'Cashless Shared Use'), 'Pay to park until 18:30, then free');
});

test("Camden's bays are left to its open data", () => {
  const { TRAFFWEB_SOURCES } = KERB;
  const camden = TRAFFWEB_SOURCES.find((s) => s.id === 'camden');
  const feature = (order_type) => ({ props: { order_type, restriction: `${order_type} Mon-Fri 8.30am-6.30pm` }, lines: [[[51.54, -0.14], [51.541, -0.14]]] });
  assert.equal(traffwebElement('camden', feature('Resident Permit Holders Parking Place'), camden.skip), null);
  assert.ok(traffwebElement('camden', feature('No Waiting'), camden.skip));
});

test('Islington zones from its MapThat map', async () => {
  const { islingtonZone } = await import('../scripts/build-kerb-tiles.mjs');
  const columns = 'CPZ,AREA_NAME,MON_TO_FRI,SAT,ADDITIONAL_MATCH_DAY_CONTROLS,AREA_SQ_KM,AREA,';
  const wkt = 'POLYGON ((-0.12 51.55, -0.11 51.55, -0.11 51.56, -0.12 51.55))';
  const zone = (values) => parseZones({ features: [islingtonZone(columns, values, wkt)] }, ZONE_LAYERS.find((l) => l.id === 'islington'))[0];
  const y = zone('Zone Y,Holloway East,8.30am - 6.30pm,8.30am - 1.30pm,Monday - Friday 6.30pm - 8.30pm~ Saturday 1:30pm 4:30pm~ Sunday and public holidays 12 noon - 4.30pm,,,');
  assert.equal(y.title, 'Zone Y');
  assert.equal(y.subtitle, 'Holloway East · Islington controlled parking zone');
  assert.equal(y.parts[0].detail, 'Mon-Fri 8.30am - 6.30pm; Sat 8.30am - 1.30pm');
  assert.match(y.notes[0], /^Also on Emirates match days: Monday - Friday 6.30pm - 8.30pm, Saturday/);
  const c = zone('Zone C,Zone C,Restrictions operate 24 hours a day,Restrictions operate 24 hours Saturday. Sunday: Midnight - 6:00am,None,,,');
  assert.equal(c.subtitle, 'Islington controlled parking zone');
  assert.equal(evaluateOption(c, monday, 60).results[0].summary, 'Pay or permit until Sun 06:00, then free');
  assert.equal(zone('Zone E Matchday,Zone E,8.30am - 6.30pm,8.30am - 1.30pm,None,,,').subtitle, 'Match day area · Islington controlled parking zone');
});

test("Haringey's hours, with event days kept apart", async () => {
  const { haringeyHours } = await import('../scripts/build-kerb-tiles.mjs');
  assert.deepEqual(haringeyHours('Monday to Friday: 10am to 12 noon, and in Priory Gardens - Monday to Saturday: 8am to 6.30pm'), {
    hours: 'Monday to Friday: 10am to 12 noon',
    notes: ['In Priory Gardens: Monday to Saturday: 8am to 6.30pm.'],
  });
  assert.equal(haringeyHours('Monday to Sunday: 8am - 6.30pm, and on event days (Tottenham Hotspur Stadium): Monday to Friday 8am - 8.30pm').hours, 'Monday to Sunday: 8am - 6.30pm');
  const event = haringeyHours('Monday to Friday: 5pm to 8.30pm, and Saturday, Sunday and Public Holidays: 12 noon to 8pm', 'Tottenham Event Day');
  assert.equal(event.eventOnly, true);
  const [zone] = parseZones(
    { features: [{ properties: { area: 'Tottenham Event Day', ...event }, geometry: { type: 'Polygon', coordinates: [[[-0.07, 51.59], [-0.06, 51.59], [-0.06, 51.6], [-0.07, 51.59]]] } }] },
    ZONE_LAYERS.find((l) => l.id === 'haringey'),
  );
  assert.equal(evaluateOption(zone, monday, 60).results[0].summary, 'Free except on event days: check the signs');
});

test("Brent's zones: the council's table wins, and zones yet to start are left out", async () => {
  const { brentZone, brentTable } = await import('../scripts/build-kerb-tiles.mjs');
  const table = brentTable(`<table><tr><td>Zone</td><td>Hours</td></tr>
    <tr><td>KH</td><td>&nbsp;8.30am - 6.30pm Monday - Friday</td></tr>
    <tr><td>KG</td><td>8.30am - 6.30pm Monday - Friday (see notes below)</td></tr>
    <tr><td>KR</td><td>8.30am - 6.30pm Monday - Friday</td></tr><tr><td>KR</td><td>8.30am - 9.00pm Monday - Sunday (Victor Road and Napier Road only)</td></tr></table>`);
  assert.deepEqual(table, { KH: '8.30am - 6.30pm Monday - Friday', KG: '8.30am - 6.30pm Monday - Friday' });
  const geometry = { type: 'Polygon', coordinates: [[[-0.25, 51.55], [-0.24, 51.55], [-0.24, 51.56], [-0.25, 51.55]]] };
  const zone = (properties) => brentZone({ properties, geometry }, table, new Date('2026-10-19'))?.properties;
  assert.equal(zone({ CPZ: 'KH', Operational: '12.00 am - 3.00 pm Mon. - Fri', operational_days: 'Monday - Friday', operational_times: '12am - 3pm' }).hours, '8.30am - 6.30pm Monday - Friday');
  const kr = zone({ CPZ: 'KR_2', Operational: '8.30 am - 9.00pm Mon. - Sun.', 'August ban': 'Monday. 8.30 am - 10.30 pm' });
  assert.equal(kr.hours, '8.30 am - 9.00pm Mon. - Sun');
  assert.deepEqual(kr.notes, ['Also over the August bank holiday weekend: Monday 8.30 am - 10.30 pm.']);
  const school = zone({ CPZ: 'SZ2 (Annesley Close)', Operational: '8.15 am - 9.15 am & 2.30 pm - 4.00 pm Mon. - Fri (School Street Zone)', operational_days: 'Monday - Friday', operational_times: '8.15am - 9.15am & 2.30pm - 4pm' });
  assert.deepEqual([school.zone, school.area, school.hours], ['SZ2', 'Annesley Close', 'Monday - Friday 8.15am - 9.15am & 2.30pm - 4pm']);
  assert.deepEqual(zone({ CPZ: 'NC2', Operational: '8.00 am - 6.30 pm Mon. - Sat. On event days 8am -' }).notes, ['Extra controls on Wembley event days: check the signs.']);
  assert.equal(zone({ CPZ: 'AB', status: 'To start on 21st Nov 26', Operational: '8.30am-6.30pm, Mon-Fri' }), undefined);
});

test("Lewisham's two-part hours and Greenwich's labels", async () => {
  const { lewishamZone, greenwichZone, greenwichRecord } = await import('../scripts/build-kerb-tiles.mjs');
  const wkt = 'MULTIPOLYGON (((-0.02 51.46, -0.01 51.46, -0.01 51.47, -0.02 51.46)))';
  const s = lewishamZone({ zone_id: 'S', zone_name: 'Deptford Central', operatingd: 'Mon-Fri/Sat', operatingt: '9am-6pm/9am-1.30pm' }, wkt);
  assert.deepEqual(s.properties, { zone: 'S', area: 'Deptford Central', hours: 'Mon-Fri 9am-6pm; Sat 9am-1.30pm' });
  assert.deepEqual(s.geometry.coordinates[0][0][0], [-0.02, 51.46]);

  const record = greenwichRecord('<dl><dt>Zone name</dt><dd>Greenwich Town Centre</dd><dt>Zone code</dt><dd>G</dd><dt>Days of operation</dt><dd>Monday to Sunday</dd><dt>Times of operation</dt><dd>Monday to Saturday 9am to 5pm, Sunday 9am to 6pm</dd></dl>');
  assert.deepEqual(record, { code: 'G', name: 'Greenwich Town Centre', hours: 'Monday to Saturday 9am to 5pm, Sunday 9am to 6pm' });
  const geometry = { type: 'MultiPolygon', coordinates: [[[[0.0, 51.48], [0.01, 51.48], [0.01, 51.49], [0.0, 51.48]]]] };
  const feature = (CPZ, code, optim, text) => ({ properties: { CPZ, 'CPZ_eligbility_namelist_zoneinfo_CPZ code': code, CPZ_eligbility_namelist_zoneinfo_CPZ_optim: optim, CPZ_eligbility_namelist_zoneinfo_Text: text }, geometry });
  assert.deepEqual(greenwichZone(feature('EX-HATCH-PERMIT-ELIGIBLE-CPZ-GREENWICH TOWN CENTRE-G', 'G', 'MON-SAT 9am-5pm_SUN 9am-6pm'), { G: record }).properties, {
    zone: 'G', area: 'Greenwich Town Centre', hours: 'Monday to Saturday 9am to 5pm, Sunday 9am to 6pm',
  });
  // The label has Abbey Wood's two zones swapped; the code field goes with the hours.
  assert.deepEqual(greenwichZone(feature('EX-HATCH-PERMIT-ELIGIBLE-CPZ-ABBEY WOOD-AW', 'AO', 'MON-FRI_9am-11am', 'Abbey Wood Outer')).properties, {
    zone: 'AO', area: 'Abbey Wood Outer', hours: 'MON-FRI 9am-11am',
  });
  assert.equal(greenwichZone(feature('EX-HATCH-PERMIT-ELIGIBLE-CPZ-LB BEXLEY-ABBEY WOOD-AW', 'AW*', 'MON-FRI_11am-1pm')), null);
  assert.equal(greenwichZone(feature('Exempt')), null);
  // The same fields, cut to ten letters.
  const short = { properties: { CPZ: 'EX-HATCH-PERMIT-ELIGIBLE-CPZ-CHARLTON-C', CPZ_eligbi: 'Charlton', CPZ_elig_1: 'C', CPZ_elig_2: 'MON-SAT_9am-6.30pm' }, geometry };
  assert.deepEqual(greenwichZone(short).properties, { zone: 'C', area: 'Charlton', hours: 'MON-SAT 9am-6.30pm' });
});

test("Hillingdon's schemes, without the map's test shapes", async () => {
  const { hillingdonZone } = await import('../src/sources/council-zones.js');
  assert.deepEqual(hillingdonZone({ Name: 'Hayes Parking Management Scheme Zone HY2', Type: 'Resident Permit Bays only', Times: '9am to 5pm - Mon to Fri', Label_2: 'Hayes - Keith Road', Zones: 'HY2' }), {
    zone: 'HY2', title: undefined, area: 'Hayes - Keith Road', hours: '9am to 5pm - Mon to Fri', permitOnly: true, unknown: 'Hours are on the signs at the entry to the zone',
  });
  const town = hillingdonZone({ Name: 'Hayes Town Scheme', Type: 'Pay and Display', Label_2: 'Hayes Town', Zones: 'TOWN CENTRE SCHEME' });
  assert.equal(town.title, 'Hayes Town Scheme');
  assert.equal(town.unknown, 'Pay and display: hours are on the signs');
  assert.equal(hillingdonZone({ Name: 'Hillingdon Hill Stop & Shop Parking Scheme', Type: 'Pay and Display', Times: '8am to 6am - Mon to Sat Max stay 2 hours', Zones: 'STOP AND SHOP' }).hours, '8am to 6pm - Mon to Sat Max stay 2 hours');
  assert.equal(hillingdonZone({ Name: 'y2', Type: 'resident' }), null);
  assert.equal(hillingdonZone({ Name: 'X1 Zone test', Times: '9am to 5pm - Mon to Sat', Zones: 'X1' }), null);
  assert.equal(hillingdonZone({ Zones: 'test' }), null);
});

test("Southwark's hours, rules and zones", async () => {
  const { southwarkHours, southwarkElements, southwarkZone } = await import('../scripts/build-kerb-tiles.mjs');
  assert.equal(southwarkHours('Mon-Fri 08:00-18:30 Sat 09:30-12:30 MaxStay: 2h NoReturn: 30m'), 'Mon-Fri 8am-6.30pm, Sat 9.30am-12.30pm (max stay 2 hours, no return within 30 minutes)');
  assert.equal(southwarkHours('00:00-00:00'), 'at any time');
  assert.equal(southwarkHours('00:00-08:00 18:30-00:00'), 'Mon-Sun 12am-8am and 6.30pm-12am');
  assert.equal(southwarkHours('Mon-Sat 08:30-18:30 MaxStay: 1h'), 'Mon-Sat 8.30am-6.30pm (max stay 1 hour)');

  const geometry = { type: 'MultiPolygon', coordinates: [[[[-0.09, 51.49], [-0.091, 51.49], [-0.09, 51.491], [-0.09, 51.49]]]] };
  const rules = (hours) => southwarkElements({ Operating_hours: hours }, geometry).map((el) => [el.y, el.r]);
  // A shared bay is one rule; the loading ban on a yellow line goes with the line.
  assert.deepEqual(rules('PB Standard days: Mon-Fri 08:30-18:30 MaxStay: 4h, PEB Standard days: Mon-Fri 08:30-18:30'), [['Shared use bay', 'Pay or permit holders Mon-Fri 8.30am-6.30pm (max stay 4 hours)']]);
  assert.deepEqual(rules('DYL Standard days: 00:00-00:00, SYKM Standard days: 07:00-10:00 16:00-19:00'), [['Double yellow line', 'No waiting at any time']]);
  assert.deepEqual(rules('PEB Standard days: Mon-Fri 08:30-18:30'), [['Permit bay', 'Permit holders only Mon-Fri 8.30am-6.30pm']]);
  const [bay] = southwarkElements({ Operating_hours: 'FB Standard days: Mon-Fri 08:30-18:30 MaxStay: 30m NoReturn: 2h' }, geometry);
  assert.deepEqual(bay.p[0][0], [51.49, -0.09]);
  assert.equal(summary(bay.r, bay.y), 'Free for up to 30 minutes until 18:30, then free');
  assert.equal(summary('Pay or permit holders Mon-Fri 8.30am-6.30pm (max stay 4 hours)', 'Shared use bay'), 'Pay to park until 18:30, then free');

  const c1 = southwarkZone({ Zone: 'C1', Zone_name: 'Bankside (C1)', Days_of_operation: 'Mon - Fri, Sat', Hours_of_operation: '0800 - 1830, 0930 - 1230' }, geometry);
  // The council's page wins for Bankside, where the map has its pay bays' hours.
  assert.equal(c1.properties.hours, 'Mon-Sun 8am-11pm');
  const g = southwarkZone({ Zone: 'G', Zone_name: 'Bermondsey (G)', Days_of_operation: 'Mon - Sun', Hours_of_operation: '0830 - 2300' }, geometry);
  assert.deepEqual(g.properties, { zone: 'G', area: 'Bermondsey', hours: 'Mon-Sun 8.30am-11pm' });
  const clink = southwarkZone({ Zone: '', Zone_name: 'RPZ Clink Street', Days_of_operation: 'Mon - Sun', Hours_of_operation: 'At all times' }, geometry);
  assert.deepEqual(clink.properties, { title: 'RPZ Clink Street', hours: 'Mon-Sun at any time' });
  assert.equal(southwarkZone({ Zone: 'PR', Zone_name: 'Peckham Road South (PR)', Days_of_operation: 'Mon_Fri', Hours_of_operation: '0830 - 1830' }, geometry).properties.hours, 'Mon-Fri 8.30am-6.30pm');
});

test("a bay code like TH-0106 isn't read as Thursday", () => {
  assert.equal(summary('Car Club Permit Holders Only TH-0106', 'Car Club Parking Place'), 'Car club vehicles only');
});

test("Havering's traffic orders: static restrictions in force, in GPS coordinates", async () => {
  const { haveringElement } = await import('../scripts/build-kerb-tiles.mjs');
  const record = (fields) => ({
    MI_PRINX: 1, KIND: 'Static', DATE_FROM: '2018-10-12T00:00:00', RESTRICTION_TYPE: 'Residents Parking',
    RESTRICTION: 'Resident permit holders only (Zone_RO3) Mon-Sat 8.30am-6.30pm',
    GEOMETRY: JSON.stringify({ type: 'LineString', coordinates: [[551655.75, 187953.9], [551684.17, 187965.0]] }),
    ...fields,
  });
  const now = new Date('2026-10-23');
  const bay = haveringElement(record(), now);
  assert.deepEqual([bay.t, bay.y, bay.g[0].length], ['havering', 'Residents Parking', 2]);
  assert.ok(Math.abs(bay.g[0][0][0] - 51.576) < 0.01 && Math.abs(bay.g[0][0][1] - 0.183) < 0.01, JSON.stringify(bay.g[0][0]));
  assert.equal(summary(bay.r, bay.y), 'Permit holders only until 18:30, then free');
  assert.equal(haveringElement(record({ KIND: 'Inventory' }), now), null);
  assert.equal(haveringElement(record({ DATE_FROM: '2027-01-01T00:00:00' }), now), null);
  assert.equal(haveringElement(record({ RESTRICTION_TYPE: '2 Wheel Parking', RESTRICTION: '2 Wheel Parking' }), now), null);
  const area = haveringElement(record({ RESTRICTION_TYPE: 'Permit Parking Area', GEOMETRY: JSON.stringify({ type: 'Polygon', coordinates: [[[551600, 187900], [551700, 187900], [551700, 188000], [551600, 187900]]] }) }), now);
  assert.equal(area.p[0].length, 4);
});

test('City of London restrictions, by map layer', async () => {
  const { cityRestriction } = await import('../src/sources/kerbside.js');
  const sat = 'Monday to Friday, 7am to 7pm and Saturday, 7am to 11am except Christmas Day, Good Friday or a Bank Holiday';
  const at = (p, layer) => { const { type, text } = cityRestriction(p, layer); return summary(text, type); };
  assert.equal(at({ HOURS: 'At any time' }, 52), 'No parking');
  assert.equal(at({ HOURS: sat }, 52), 'No parking until 19:00, then free');
  assert.equal(at({ HOURS: 'Monday to Sunday, 10pm to 7am' }, 51), 'Free until 22:00, then no parking');
  assert.equal(at({ PRESCRIBED_HOURS: sat, CHARGE_HOURS: sat.replace(/7am to 7pm/, '8am to 7pm'), MAXIMUM_STAY: '4 Hours' }, 69), 'Pay to park until 19:00, then free');
  assert.equal(at({ PRESCRIBED_HOURS: '7 a.m. - 7 p.m. Mon-Fri 7 a.m. - 11 a.m. Sat except Christmas Day' }, 70), 'Taxis only until 19:00, then free');
  assert.equal(at({ PRESCRIBED_HOURS: 'At any time' }, 72), 'Blue Badge holders only');
});

test("the published tiles give back each council's lines and bays", async () => {
  // The first crosses a tile's edge, so it's in two of them.
  const mine = { t: 'havering', y: 'No waiting', r: 'No waiting Mon-Sat 8am-6.30pm', g: [[[51.575, 0.183], [51.576, 0.223]]] };
  const other = { ...mine, t: 'redbridge', g: [[[51.575, 0.083], [51.576, 0.084]]] };
  const tiles = buildKerbTiles([mine, other]);
  assert.ok(tiles.size > 2);
  const index = { updated: '2026-12-14', sources: { havering: '2026-12-07', redbridge: '2026-12-14' }, step: STEP, tiles: [...tiles.keys()] };
  const read = (changes) => async (path) => {
    const name = /([^/]+)\.json/.exec(path)[1];
    return JSON.stringify(name === 'index' ? { ...index, ...changes } : tileFile(tiles.get(name)));
  };
  const published = await KERB.publishedKerb(read());
  assert.deepEqual(await published.council('havering'), [{ t: mine.t, y: mine.y, r: mine.r, g: mine.g }]);
  assert.equal((await published.council('redbridge')).length, 1);
  assert.deepEqual(await published.council('harrow'), []);
  assert.equal(published.sources.havering, '2026-12-07');
  // Tiles in another shape aren't used.
  assert.equal(await KERB.publishedKerb(read({ format: 99 })), null);
});

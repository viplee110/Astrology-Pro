import assert from "node:assert/strict";
import { DEFAULT_ASPECT_ANGLES, DEFAULT_BODY_KEYS, DEFAULT_POINT_KEYS, HOUSE_SYSTEMS } from "../src/astro/constants.js";
import { minAngle, toUtcParts } from "../src/astro/format.js";
import { createQuickInterpretation } from "../src/astro/interpretations.js";
import { offsetForLocalTime } from "../src/astro/timezone.js";
import { SwissChartEngine } from "../src/astro/swissEngine.js";
import { createAiPrompt, createMarkdown, createPlainText } from "../src/export/markdown.js";

const SAMPLE_INPUT = {
  profileName: "验证样例",
  subjectType: "self",
  tags: "verify",
  birthDate: "1995-08-12",
  birthTime: "14:35",
  locationName: "上海，中国",
  timezone: 8,
  latitude: 31.2304,
  longitude: 121.4737,
  coordinatePrecision: "城市级",
  houseSystem: "P",
  zodiacMode: "tropical",
  notes: "档案中的个人解读",
};

const SAMPLE_TARGET = {
  ...SAMPLE_INPUT,
  profileName: "验证样例行运",
  birthDate: "2026-06-13",
  birthTime: "12:00",
};

const SAMPLE_PARTNER = {
  ...SAMPLE_INPUT,
  profileName: "验证合盘对象",
  birthDate: "1996-02-20",
  birthTime: "09:15",
};

const OPTIONS = {
  aspectAngles: DEFAULT_ASPECT_ANGLES,
  aspectOrb: 6,
  bodyKeys: DEFAULT_BODY_KEYS,
  pointKeys: DEFAULT_POINT_KEYS,
  patternParticipants: "core",
  lotFormulaSet: "paulus",
  timelineDays: 30,
  timelineOrb: 0.5,
  longTermStartAge: 20,
  longTermEndAge: 30,
  longTermSegmentYears: 5,
  longTermOrb: 0.5,
};

const engine = await new SwissChartEngine().init();

try {
  verifyUtcConversion();
  verifyTimeZoneOffsets();
  const natal = engine.calculateNatal(SAMPLE_INPUT, OPTIONS);
  verifyNatalShape(natal);
  verifyAgainstDirectSwiss(natal);
  verifyZodiacModeReset();
  verifyHouseSystems();

  const predictive = engine.calculatePredictive(SAMPLE_INPUT, SAMPLE_TARGET, OPTIONS, natal);
  assert.ok(predictive.transit.bodies.length >= 10, "transit chart should contain core bodies");
  assert.ok(Array.isArray(predictive.transitAspects), "transit aspects should be an array");

  const relationship = engine.calculateRelationship(SAMPLE_INPUT, SAMPLE_PARTNER, OPTIONS, natal);
  assert.ok(relationship.personB.bodies.length >= 10, "relationship personB should contain core bodies");
  assert.ok(Array.isArray(relationship.synastry), "synastry should be an array");

  const workbook = { natal, predictive, relationship, longTerm: engine.calculateLongTermStructure(SAMPLE_INPUT, OPTIONS, natal) };
  verifyQuickInterpretation(natal);
  verifyExports(workbook);

  const summary = {
    engine: natal.engine,
    utc: natal.utc.iso,
    sun: pick(natal, "sun"),
    moon: pick(natal, "moon"),
    asc: natal.angles.find((angle) => angle.key === "ASC")?.formatted,
    aspects: natal.aspects.length,
    predictiveAspects: predictive.transitAspects.length,
    relationshipAspects: relationship.synastry.length,
  };
  console.log(JSON.stringify({ ok: true, summary }, null, 2));
} finally {
  engine.destroy();
}

function verifyUtcConversion() {
  const utc = toUtcParts(SAMPLE_INPUT.birthDate, SAMPLE_INPUT.birthTime, SAMPLE_INPUT.timezone);
  assert.equal(utc.iso, "1995-08-12T06:35:00.000Z", "Shanghai UTC+8 conversion should be exact");
}

function verifyTimeZoneOffsets() {
  assert.equal(offsetForLocalTime("Asia/Shanghai", "2026-06-13", "12:00"), 8, "Shanghai should be UTC+8");
  assert.equal(offsetForLocalTime("America/New_York", "2026-01-15", "12:00"), -5, "New York winter should be UTC-5");
  assert.equal(offsetForLocalTime("America/New_York", "2026-07-15", "12:00"), -4, "New York summer should observe DST");
  assert.equal(offsetForLocalTime("Europe/London", "2026-01-15", "12:00"), 0, "London winter should be UTC+0");
  assert.equal(offsetForLocalTime("Europe/London", "2026-07-15", "12:00"), 1, "London summer should observe BST");
}

function verifyNatalShape(chart) {
  assert.equal(chart.type, "natal");
  assert.equal(chart.utc.iso, "1995-08-12T06:35:00.000Z");
  assert.ok(chart.jdUt > 2449900 && chart.jdUt < 2450100, "Julian day should be in expected 1995 range");
  assert.equal(chart.houses.length, 12, "chart should contain 12 houses");
  assert.ok(chart.bodies.length >= 10, "chart should contain core bodies");
  assert.ok(chart.angles.some((angle) => angle.key === "ASC"), "ASC should exist");
  assert.ok(chart.angles.some((angle) => angle.key === "MC"), "MC should exist");
  assert.ok(chart.virtualPoints.some((point) => point.key === "fortune"), "Part of Fortune should exist");

  for (const body of chart.bodies) {
    assert.ok(Number.isFinite(body.longitude), `${body.key} longitude should be finite`);
    assert.ok(body.longitude >= 0 && body.longitude < 360, `${body.key} longitude should be normalized`);
    assert.ok(body.house >= 1 && body.house <= 12, `${body.key} house should be 1-12`);
    assert.ok(body.formatted.includes("座"), `${body.key} should have a Chinese zodiac placement`);
  }

  for (let index = 1; index < chart.aspects.length; index += 1) {
    assert.ok(chart.aspects[index - 1].orb <= chart.aspects[index].orb, "aspects should be sorted by orb");
  }
}

function verifyAgainstDirectSwiss(chart) {
  const swe = engine.swe;
  const flags = swe.SEFLG_SWIEPH | swe.SEFLG_SPEED;
  const bodyMap = new Map(chart.bodies.map((body) => [body.key, body]));
  const directBodies = [
    ["sun", swe.SE_SUN],
    ["moon", swe.SE_MOON],
    ["mercury", swe.SE_MERCURY],
    ["venus", swe.SE_VENUS],
    ["mars", swe.SE_MARS],
    ["jupiter", swe.SE_JUPITER],
    ["saturn", swe.SE_SATURN],
  ];

  for (const [key, id] of directBodies) {
    const direct = swe.calc_ut(chart.jdUt, id, flags);
    assertApprox(bodyMap.get(key).longitude, direct[0], 0.000001, `${key} longitude should match direct Swiss Ephemeris`);
    assertLinearApprox(bodyMap.get(key).speed, direct[3], 0.000001, `${key} speed should match direct Swiss Ephemeris`);
  }

  const housesRaw = swe.houses(chart.jdUt, SAMPLE_INPUT.latitude, SAMPLE_INPUT.longitude, SAMPLE_INPUT.houseSystem);
  const asc = chart.angles.find((angle) => angle.key === "ASC");
  const mc = chart.angles.find((angle) => angle.key === "MC");
  assertApprox(asc.longitude, housesRaw.ascmc[swe.SE_ASC], 0.000001, "ASC should match direct Swiss Ephemeris houses");
  assertApprox(mc.longitude, housesRaw.ascmc[swe.SE_MC], 0.000001, "MC should match direct Swiss Ephemeris houses");
}

function verifyZodiacModeReset() {
  const tropicalA = engine.calculateNatal(SAMPLE_INPUT, OPTIONS);
  const sidereal = engine.calculateNatal({ ...SAMPLE_INPUT, zodiacMode: "sidereal-lahiri" }, OPTIONS);
  const tropicalB = engine.calculateNatal(SAMPLE_INPUT, OPTIONS);
  const tropicalSunA = pickRaw(tropicalA, "sun").longitude;
  const tropicalSunB = pickRaw(tropicalB, "sun").longitude;
  const siderealSun = pickRaw(sidereal, "sun").longitude;

  assertApprox(tropicalSunA, tropicalSunB, 0.000001, "tropical calculation should remain stable after sidereal mode");
  assert.ok(minAngle(tropicalSunA, siderealSun) > 20, "sidereal Lahiri Sun should differ materially from tropical Sun");
}

function verifyHouseSystems() {
  for (const houseSystem of Object.keys(HOUSE_SYSTEMS)) {
    const chart = engine.calculateNatal({ ...SAMPLE_INPUT, houseSystem }, OPTIONS);
    assert.equal(chart.houses.length, 12, `${houseSystem} should produce 12 houses`);
    for (const house of chart.houses) {
      assert.ok(Number.isFinite(house.longitude), `${houseSystem} house longitude should be finite`);
      assert.ok(house.longitude >= 0 && house.longitude < 360, `${houseSystem} house longitude should be normalized`);
    }
    for (const body of chart.bodies) {
      assert.ok(body.house >= 1 && body.house <= 12, `${houseSystem} ${body.key} house should be 1-12`);
    }
  }
}

function verifyExports(workbook) {
  const markdown = createMarkdown(workbook, "full");
  const guideMarkdown = createMarkdown(workbook, "guide");
  const guide = createQuickInterpretation(workbook.natal);
  const cards = [...guide.corePlacements, ...guide.angles, ...guide.topAspects, ...guide.houseFocus, ...guide.patternInsights];
  const insights = [...guide.overview, ...cards.map((card) => card.text), guide.disclaimer];
  const assertDataOnly = (text) => {
    assert.doesNotMatch(text, /快速星象解释|核心落点|四轴提示|重点相位|档案中的个人解读|标签：verify/);
    assert.ok(insights.every((line) => !text.includes(line)), "data must not contain interpretations");
  };
  assert.ok(markdown.includes("## 出生资料"), "markdown should include birth data");
  for (const title of ["行星落点", "行星与四轴/虚点相位", "行星之间相位", "统计与格局", "古典占星", "预测盘", "长期结构元数据", "关系盘"]) {
    assert.ok(markdown.includes(`## ${title}`), `missing full chart section: ${title}`);
  }
  assert.ok(guideMarkdown.startsWith("# 快速星象解释"));
  assert.ok(insights.every((line) => guideMarkdown.includes(line)));
  assert.doesNotMatch(guideMarkdown, /出生资料|档案名|1995-08-12|经纬度|计算设置|行星落点|验证样例|档案中的个人解读|°|\|/);
  assertDataOnly(guide.overviewData);
  for (const card of cards) {
    assert.ok(card.data && !/undefined|NaN/.test(card.data), card.title);
    assertDataOnly(card.data);
  }
  for (const mode of ["full", "natal", "predictive", "longTerm", "relationship", "classical"]) {
    assertDataOnly(createMarkdown(workbook, mode));
    assertDataOnly(createPlainText(workbook, mode));
  }
  for (const mode of ["natal", "predictive", "relationship", "classical"]) {
    const prompt = createAiPrompt(workbook, mode);
    assert.ok(prompt.includes("不要编造资料里没有的星体位置"), "AI prompt should constrain hallucination");
    assert.ok(prompt.includes("以下是结构化星盘资料"), "AI prompt should include chart data marker");
    assert.ok(prompt.trimEnd().endsWith(createMarkdown(workbook, mode).trimEnd()));
    assertDataOnly(prompt);
  }
}

function verifyQuickInterpretation(chart) {
  const guide = createQuickInterpretation(chart);
  assert.ok(guide.overview.length >= 2, "quick guide should include overview insights");
  assert.ok(guide.corePlacements.some((item) => item.title.includes("太阳")), "quick guide should explain Sun placement");
  assert.ok(guide.angles.some((item) => item.title.includes("上升")), "quick guide should explain ASC");
  assert.ok(guide.topAspects.length > 0, "quick guide should include top aspects");
}

function pick(chart, key) {
  const body = pickRaw(chart, key);
  return `${body.formatted} / ${body.house}宫`;
}

function pickRaw(chart, key) {
  const body = chart.bodies.find((item) => item.key === key);
  assert.ok(body, `${key} should exist`);
  return body;
}

function assertApprox(actual, expected, tolerance, message) {
  const delta = minAngle(actual, expected);
  assert.ok(delta <= tolerance, `${message}; delta=${delta}`);
}

function assertLinearApprox(actual, expected, tolerance, message) {
  const delta = Math.abs(actual - expected);
  assert.ok(delta <= tolerance, `${message}; delta=${delta}`);
}

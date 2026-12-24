// The Vietnamese lunar calendar, after Hồ Ngọc Đức's algorithm (new moons and the sun's longitude
// from Jean Meeus' "Astronomical Algorithms"), reckoned at UTC+7. JavaScript's own Chinese calendar
// won't do: it counts from UTC+8, and ICU's puts Tết 2027 a day late (that new moon is minutes from
// midnight in Beijing).

const ZONE = 7 / 24;
const RAD = Math.PI / 180;

/** The Julian day number of a "2026-12-24" day. */
const julianDay = (day: string) => Date.parse(`${day}T00:00:00Z`) / 86_400_000 + 2_440_588;

/** The local day of the k-th new moon after 1900-01-01. */
function newMoonDay(k: number): number {
  const T = k / 1236.85;
  const T2 = T * T;
  const T3 = T2 * T;
  const mean = 2415020.75933 + 29.53058868 * k + 0.0001178 * T2 - 0.000000155 * T3 + 0.00033 * Math.sin((166.56 + 132.87 * T - 0.009173 * T2) * RAD);
  const M = 359.2242 + 29.10535608 * k - 0.0000333 * T2 - 0.00000347 * T3;
  const Mpr = 306.0253 + 385.81691806 * k + 0.0107306 * T2 + 0.00001236 * T3;
  const F = 21.2964 + 390.67050646 * k - 0.0016528 * T2 - 0.00000239 * T3;
  const sin = (degrees: number) => Math.sin(degrees * RAD);
  const correction =
    (0.1734 - 0.000393 * T) * sin(M) + 0.0021 * sin(2 * M) - 0.4068 * sin(Mpr) + 0.0161 * sin(2 * Mpr) - 0.0004 * sin(3 * Mpr) +
    0.0104 * sin(2 * F) - 0.0051 * sin(M + Mpr) - 0.0074 * sin(M - Mpr) + 0.0004 * sin(2 * F + M) - 0.0004 * sin(2 * F - M) -
    0.0006 * sin(2 * F + Mpr) + 0.001 * sin(2 * F - Mpr) + 0.0005 * sin(2 * Mpr + M);
  const deltaT = T < -11 ? 0.001 + 0.000839 * T + 0.0002261 * T2 - 0.00000845 * T3 - 0.000000081 * T * T3 : -0.000278 + 0.000265 * T + 0.000262 * T2;
  return Math.floor(mean + correction - deltaT + 0.5 + ZONE);
}

/** Which twelfth of its yearly path the sun is in as a local day begins (0 from the spring equinox). */
function sunSector(dayNumber: number): number {
  const T = (dayNumber - 0.5 - ZONE - 2451545) / 36525;
  const M = (357.5291 + 35999.0503 * T - 0.0001559 * T * T - 0.00000048 * T * T * T) * RAD;
  const mean = 280.46645 + 36000.76983 * T + 0.0003032 * T * T;
  const L = mean + (1.9146 - 0.004817 * T - 0.000014 * T * T) * Math.sin(M) + (0.019993 - 0.000101 * T) * Math.sin(2 * M) + 0.00029 * Math.sin(3 * M);
  return Math.floor((((L % 360) + 360) % 360) / 30);
}

/** The first day of lunar month 11 (the one holding the winter solstice) in a solar year. */
function month11(year: number): number {
  const k = Math.floor((julianDay(`${year}-12-31`) - 2415021) / 29.530588853);
  const start = newMoonDay(k);
  return sunSector(start) >= 9 ? newMoonDay(k - 1) : start;
}

export function lunarDate(day: string): { month: number; day: number; leap: boolean } {
  const n = julianDay(day);
  const k = Math.floor((n - 2415021.076998695) / 29.530588853);
  let start = newMoonDay(k + 1);
  if (start > n) start = newMoonDay(k);
  const year = Number(day.slice(0, 4));
  let a11 = month11(year);
  let b11 = a11;
  if (a11 >= start) a11 = month11(year - 1);
  else b11 = month11(year + 1);
  const since = Math.floor((start - a11) / 29);
  let month = since + 11;
  let leap = false;
  if (b11 - a11 > 365) {
    // A leap year: the leap month is the first in which the sun changes no sector.
    const k0 = Math.floor((a11 - 2415021.076998695) / 29.530588853 + 0.5);
    let i = 1;
    let arc = sunSector(newMoonDay(k0 + i));
    let before: number;
    do {
      before = arc;
      i++;
      arc = sunSector(newMoonDay(k0 + i));
    } while (arc !== before && i < 14);
    const leapAt = i - 1;
    if (since >= leapAt) {
      month = since + 10;
      leap = since === leapAt;
    }
  }
  if (month > 12) month -= 12;
  return { month, day: n - start + 1, leap };
}

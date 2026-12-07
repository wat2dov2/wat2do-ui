const RAD = Math.PI / 180;

/**
 * Where the sun stands at a moment, seen from a place on Earth (after
 * Vladimir Agafonkin's SunCalc, BSD): altitude above the horizon and azimuth
 * from south, positive toward west, both in radians.
 */
export function sunPosition(timeMs: number, latitude: number, longitude: number): { altitude: number; azimuth: number } {
  const days = timeMs / 864e5 - 0.5 + 2440588 - 2451545;
  const meanAnomaly = RAD * (357.5291 + 0.98560028 * days);
  const center = RAD * (1.9148 * Math.sin(meanAnomaly) + 0.02 * Math.sin(2 * meanAnomaly) + 0.0003 * Math.sin(3 * meanAnomaly));
  const eclipticLongitude = meanAnomaly + center + RAD * 102.9372 + Math.PI;
  const obliquity = RAD * 23.4397;
  const declination = Math.asin(Math.sin(obliquity) * Math.sin(eclipticLongitude));
  const rightAscension = Math.atan2(Math.sin(eclipticLongitude) * Math.cos(obliquity), Math.cos(eclipticLongitude));
  const siderealTime = RAD * (280.16 + 360.9856235 * days) + RAD * longitude;
  const hourAngle = siderealTime - rightAscension;
  const phi = RAD * latitude;
  return {
    altitude: Math.asin(Math.sin(phi) * Math.sin(declination) + Math.cos(phi) * Math.cos(declination) * Math.cos(hourAngle)),
    azimuth: Math.atan2(Math.sin(hourAngle), Math.cos(hourAngle) * Math.sin(phi) - Math.tan(declination) * Math.cos(phi)),
  };
}

// Tokyo uses UTC+09 throughout the year. Day numbers support calendar-day differences.
export function tokyoDay(instant) {
  return Math.floor((new Date(instant).getTime() + 9 * 3_600_000) / 86_400_000)
}

const twoDigits = (value: number): string => String(value).padStart(2, "0");

export function isoDate(date: Date): string {
  return `${date.getFullYear()}-${twoDigits(date.getMonth() + 1)}-${twoDigits(date.getDate())}`;
}

export function hourMinute(date: Date): string {
  return `${twoDigits(date.getHours())}:${twoDigits(date.getMinutes())}`;
}

export function dayMonthTime(date: Date): string {
  return `${twoDigits(date.getDate())}/${twoDigits(date.getMonth() + 1)} ${hourMinute(date)}`;
}

export function isoSeconds(date: Date = new Date()): string {
  return `${isoDate(date)}T${hourMinute(date)}:${twoDigits(date.getSeconds())}`;
}

export function unixNow(): number {
  return Math.trunc(Date.now() / 1000);
}

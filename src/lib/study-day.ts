import type { StudyDate } from '../types';
import { now } from './clock.ts';

export const defaultBoundaryMinutes = 4 * 60;

export function isStudyDate(value: unknown): value is StudyDate {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/u.test(value)) return false;
  const day = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(+day) && day.toISOString().startsWith(value);
}

/** Advance a calendar label without applying local time or a 24-hour epoch interval. */
export function addStudyDays(day: StudyDate, count: number): StudyDate {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + count);
  return date.toISOString().split('T')[0];
}

/** Date resolves a missing local boundary forward and a repeated boundary to its first occurrence. */
export function studyDateAt(instant = now(), boundaryMinutes = defaultBoundaryMinutes): StudyDate {
  if (!Number.isFinite(instant.getTime()) || !Number.isInteger(boundaryMinutes) ||
      boundaryMinutes < 0 || boundaryMinutes >= 1440) {
    throw new RangeError('Invalid study day or boundary.');
  }
  const boundary = new Date(instant);
  boundary.setHours(Math.floor(boundaryMinutes / 60), boundaryMinutes % 60, 0, 0);
  const day = new Date(instant);
  if (instant < boundary) day.setDate(day.getDate() - 1);
  return [String(day.getFullYear()).padStart(4, '0'), String(day.getMonth() + 1).padStart(2, '0'),
    String(day.getDate()).padStart(2, '0')].join('-');
}

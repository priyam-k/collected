import { describe, expect, it } from 'vitest';
import { parseQuickAdd } from './api';

const NOW = new Date(2026, 11, 3, 10, 0, 0); // Thursday, local time
const SECTIONS = ['homework', 'career', 'errands'];

describe('demo quick add', () => {
  it('files #Section under that section, case-insensitively, and reads the date and time', () => {
    const r = parseQuickAdd('Buy coffee tomorrow 3pm #Errands', SECTIONS, NOW);
    expect(r).toMatchObject({ title: 'Buy coffee', labels: ['errands'], project: null, allDay: false });
    expect(new Date(r.dueAt!)).toEqual(new Date(2026, 11, 4, 15, 0, 0));
  });

  it('keeps @label and a #project that is not a section apart', () => {
    expect(parseQuickAdd('Email recruiter @career #Work', SECTIONS, NOW)).toMatchObject({ title: 'Email recruiter', labels: ['career'], project: 'Work', dueAt: null });
  });

  it('reads a bare day as all-day, a weekday as the next one, and 24-hour times', () => {
    const day = parseQuickAdd('Laundry today', SECTIONS, NOW);
    expect(day.allDay).toBe(true);
    expect(new Date(day.dueAt!).getDate()).toBe(3);
    expect(new Date(parseQuickAdd('Gym fri 18:30', SECTIONS, NOW).dueAt!)).toEqual(new Date(2026, 11, 4, 18, 30, 0));
    expect(new Date(parseQuickAdd('Review thursday', SECTIONS, NOW).dueAt!).getDate()).toBe(10);
  });

  it('leaves words that only look like dates or times alone', () => {
    expect(parseQuickAdd('Read chapter 12', SECTIONS, NOW)).toMatchObject({ title: 'Read chapter 12', dueAt: null });
    expect(parseQuickAdd('Call Sunita about 3 things', SECTIONS, NOW)).toMatchObject({ title: 'Call Sunita about 3 things', dueAt: null });
    expect(parseQuickAdd('  ', SECTIONS, NOW).title).toBe('');
  });
});

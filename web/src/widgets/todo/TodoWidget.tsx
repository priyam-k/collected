import { useMemo, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { Check, CornerDownRight, Plus } from 'lucide-react';
import { toast } from 'sonner';
import { SOURCE_LABELS, isTodoApp, resolveTodoApp, todoistPushConfigSchema, type EffectiveItem } from '@collected/shared';
import { WidgetHeader } from '@/dashboard/WidgetHeader';
import { useCloseTask, useItems, useQuickAddTask, useSetOverride, useSettings, useSources } from '@/lib/queries';
import { friendlyDate } from '@/lib/time';
import { cn } from '@/lib/utils';
import { safeColor } from '@/lib/color';
import { ItemPopover } from '@/widgets/ItemPopover';
import { EmptyState, ErrorState, ListSkeleton } from '@/widgets/Placeholder';
import { useScrollEdges, windowFromNow } from '@/widgets/shared';
import type { WidgetProps } from '@/widgets/types';
import { useNow } from '@/widgets/useNow';

interface Row {
  item: EffectiveItem;
  depth: number;
}

interface Section {
  key: string;
  label: string;
  rows: Row[];
}

/** The item id of a subtask's parent (Todoist and Google Tasks both nest), or null. */
function parentIdOf(it: EffectiveItem): string | null {
  const raw = it.raw as { parentId?: string | null; listId?: string };
  if (!raw.parentId) return null;
  if (it.source === 'todoist') return `todoist:${raw.parentId}`;
  if (it.source === 'gtasks' && raw.listId) return `gtasks:${raw.listId}:${raw.parentId}`;
  return null;
}

/** Overdue first (most overdue first), then by due date, undated last. */
function byUrgency(a: EffectiveItem, b: EffectiveItem): number {
  const da = a.dueAt ? new Date(a.dueAt).getTime() : Infinity;
  const db = b.dueAt ? new Date(b.dueAt).getTime() : Infinity;
  return da - db;
}

/** Orders items so subtasks follow their parent (indented). Orphans (parent not shown) stay top-level. */
function nest(items: EffectiveItem[]): Row[] {
  const byId = new Map(items.map((i) => [i.id, i]));
  const children = new Map<string, EffectiveItem[]>();
  const top: EffectiveItem[] = [];
  for (const it of items) {
    const pid = parentIdOf(it);
    if (pid && byId.has(pid)) children.set(pid, [...(children.get(pid) ?? []), it]);
    else top.push(it);
  }
  top.sort(byUrgency);
  const out: Row[] = [];
  const walk = (it: EffectiveItem, depth: number) => {
    out.push({ item: it, depth });
    for (const c of (children.get(it.id) ?? []).sort(byUrgency)) walk(c, depth + 1);
  };
  for (const it of top) walk(it, 0);
  return out;
}

/**
 * Sections come from the `todo.sections` label order. Homework = effective assignments + Todoist tasks with the
 * homework label. Other Todoist tasks go to the first section whose label they carry, else "Other".
 * Subtasks inherit their parent's section.
 */
function buildSections(items: EffectiveItem[], order: string[], homeworkLabel: string): Section[] {
  const labels = order.length ? [...order] : [homeworkLabel];
  if (!labels.includes(homeworkLabel)) labels.unshift(homeworkLabel);
  const buckets = new Map<string, EffectiveItem[]>(labels.map((l) => [l, []]));
  const other: EffectiveItem[] = [];
  const byId = new Map(items.map((i) => [i.id, i]));
  const sectionOf = (it: EffectiveItem, seen = new Set<string>()): string => {
    if (it.kind === 'assignment') return homeworkLabel;
    const pid = parentIdOf(it);
    if (pid && byId.has(pid) && !seen.has(pid)) {
      seen.add(pid);
      return sectionOf(byId.get(pid)!, seen);
    }
    const hit = labels.find((l) => it.labels.map((x) => x.toLowerCase()).includes(l.toLowerCase()));
    return hit ?? '__other';
  };
  for (const it of items) {
    const key = sectionOf(it);
    if (key === '__other') other.push(it);
    else buckets.get(key)!.push(it);
  }
  const sections: Section[] = labels.map((l) => ({ key: l, label: l.charAt(0).toUpperCase() + l.slice(1), rows: nest(buckets.get(l)!) }));
  if (other.length) sections.push({ key: '__other', label: 'Other', rows: nest(other) });
  return sections;
}

const sourceTag = (it: EffectiveItem) => (it.source === 'canvas_ical' ? 'Canvas' : SOURCE_LABELS[it.source]);

export function TodoWidget({ size }: WidgetProps) {
  const fade = useScrollEdges();
  const settings = useSettings();
  const sources = useSources();
  const win = useMemo(() => windowFromNow(60), []);
  const dated = useItems({ kind: ['assignment', 'task'], to: win.to, limit: 500 });
  const undated = useItems({ kind: ['task'], limit: 200 });
  const setOverride = useSetOverride();
  const closeTask = useCloseTask();
  const quickAdd = useQuickAddTask();
  const [text, setText] = useState('');
  const [tab, setTab] = useState<string>('__all');
  const [flat, setFlat] = useState(false);
  // ids whose complete request is in flight: the row stays until the list refetches, and a second click would send it again
  const [completing, setCompleting] = useState<ReadonlySet<string>>(() => new Set());
  const now = useNow(60_000).getTime();
  const isLate = (it: EffectiveItem) => !!it.dueAt && new Date(it.dueAt).getTime() < now;

  const cfg = todoistPushConfigSchema.parse(settings.data?.['todoist.push'] ?? {});
  const order = (settings.data?.['todo.sections'] as string[] | undefined) ?? [];
  const todoist = sources.data?.find((s) => s.id === 'todoist');
  const todoistOn = !!todoist && todoist.status === 'connected';
  const gtasks = sources.data?.find((s) => s.id === 'gtasks');
  const gtasksOn = !!gtasks && gtasks.status === 'connected';
  // Where the add-task box sends: Settings → Todoist sync → "Add new tasks to", else whichever app is connected.
  const app = resolveTodoApp(settings.data?.['todo.defaultApp'], { todoist: todoistOn, gtasks: gtasksOn });

  const merged = useMemo(() => {
    const seen = new Set<string>();
    const out: EffectiveItem[] = [];
    for (const it of [...(dated.data ?? []), ...(undated.data ?? []).filter((t) => !t.dueAt)]) {
      if (seen.has(it.id)) continue;
      seen.add(it.id);
      out.push(it);
    }
    return out;
  }, [dated.data, undated.data]);

  const sections = useMemo(() => buildSections(merged, order, cfg.commonLabel), [merged, order, cfg.commonLabel]);
  const all: Section = useMemo(() => ({ key: '__all', label: 'All', rows: nest(merged) }), [merged]);
  const overdue = merged.filter(isLate).length;

  const err = dated.error ?? undated.error;
  if (err) return <ErrorState error={err} onRetry={() => { void dated.refetch(); void undated.refetch(); }} />;
  const narrow = size.tier === 'xs' || size.tier === 'sm';

  const columns = !flat && (size.tier === 'lg' || (size.tier === 'md' && size.aspect !== 'tall'));
  const tabs = [all, ...sections];
  const active = tabs.find((s) => s.key === tab) ?? all;

  const complete = (it: EffectiveItem) => {
    if (completing.has(it.id)) return;
    setCompleting((prev) => new Set(prev).add(it.id));
    const run = isTodoApp(it.source) ? closeTask.mutateAsync({ source: it.source, externalId: it.externalId }) : setOverride.mutateAsync({ id: it.id, done: true });
    run
      .catch((e: Error) => toast.error(e.message))
      .finally(() =>
        setCompleting((prev) => {
          const next = new Set(prev);
          next.delete(it.id);
          return next;
        }),
      );
  };
  const submitQuickAdd = (e: FormEvent) => {
    e.preventDefault();
    if (!text.trim()) return;
    if (!app) return;
    quickAdd.mutate(
      { app, text: text.trim() },
      {
        onSuccess: (row) => {
          setText('');
          // A new task can land far down the list (no date sorts last), so say where it went.
          const key = buildSections([row], order, cfg.commonLabel).find((s) => s.rows.length)?.label ?? 'Other';
          toast.success(`Added to ${key}`, { description: row.dueAt ? `${row.title} · ${friendlyDate(row.dueAt, { withTime: true, allDay: row.allDay })}` : row.title });
        },
        onError: (err) => toast.error(err.message),
      },
    );
  };

  // The hint names a label that is one of this board's sections, so the example files the task somewhere visible.
  const hintLabel = order.find((l) => l.toLowerCase() !== cfg.commonLabel.toLowerCase()) ?? 'grocery';

  const list = (s: Section) =>
    s.rows.length ? (
      <ul className="flex flex-col">
        {s.rows.map(({ item: it, depth }) => {
          const late = isLate(it);
          const raw = it.raw as { projectName?: string };
          const color = safeColor(it.course?.color);
          const busy = completing.has(it.id);
          return (
            <li key={it.id} className="group/row flex items-start gap-3 rounded-[14px] px-2.5 py-[9px] transition-colors hover:bg-well" style={{ paddingLeft: 10 + depth * 18 }}>
              {depth > 0 && <CornerDownRight className="mt-1 size-3 shrink-0 text-ter/60" />}
              <button
                type="button"
                aria-label={`Complete ${it.title}`}
                title={isTodoApp(it.source) ? `Complete this task in ${SOURCE_LABELS[it.source]}` : 'Mark done here only. Canvas / Gradescope are never changed.'}
                disabled={busy}
                aria-busy={busy}
                onClick={() => complete(it)}
                onMouseDown={(e) => e.stopPropagation()}
                className={cn('group/check mt-[1px] grid size-5 shrink-0 place-items-center rounded-full border-[1.5px] text-surface transition-colors disabled:opacity-50', late ? 'border-critical hover:bg-critical' : it.course ? 'hover:bg-[var(--c)]' : 'border-line-strong hover:bg-ink', busy && (late ? 'bg-critical' : it.course ? 'bg-[var(--c)]' : 'bg-ink'))}
                style={it.course && !late ? ({ borderColor: color ?? 'var(--ter)', '--c': color ?? 'var(--ink)' } as React.CSSProperties) : undefined}
              >
                <Check className={cn('size-3 opacity-0 transition-opacity group-hover/row:opacity-100 group-focus-visible/check:opacity-100', busy && 'opacity-100')} />
              </button>
              <div className="min-w-0 flex-1">
                <ItemPopover item={it}>
                  <span className="block truncate text-[13.5px] font-medium leading-[1.35]">{it.title}</span>
                </ItemPopover>
                <div className="mt-1 flex min-w-0 items-center gap-2 overflow-hidden whitespace-nowrap text-[11.5px]">
                  {it.dueAt ? (
                    <span className={cn('shrink-0 font-medium', late ? 'text-critical' : 'text-sub')}>
                      {friendlyDate(it.dueAt, { withTime: true, allDay: it.allDay })}
                      {late && ' · overdue'}
                    </span>
                  ) : (
                    <span className="shrink-0 text-ter">no date</span>
                  )}
                  {it.course && <span className="shrink-0 font-medium" style={{ color: color ?? 'var(--sub)' }}>{it.course.code}</span>}
                  {isTodoApp(it.source) && raw.projectName && <span className="min-w-0 truncate text-ter" title={raw.projectName}>{raw.projectName}</span>}
                  <span className="flex-1" />
                  {!narrow && <span className="shrink-0 text-ter" title={`Pulled from ${SOURCE_LABELS[it.source]}${it.linkedIds.length ? ' (linked with the other source)' : ''}`}>{sourceTag(it)}</span>}
                </div>
              </div>
            </li>
          );
        })}
      </ul>
    ) : (
      <p className="px-3 py-2 text-xs text-ter">Nothing here.</p>
    );

  return (
    <div className="flex h-full flex-col">
      <WidgetHeader>
        {overdue > 0 && (
          <span className="flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-[11px] text-[12.5px] font-semibold text-critical" style={{ background: 'color-mix(in srgb, var(--critical) 11%, var(--surface))' }}>
            <span className="size-1.5 rounded-full bg-critical" />
            {overdue} overdue
          </span>
        )}
        <span className="grid h-7 shrink-0 place-items-center whitespace-nowrap rounded-full bg-well px-[11px] text-[12.5px] font-medium text-sub">{merged.length} open</span>
      </WidgetHeader>
      <div className="flex shrink-0 flex-wrap gap-1.5 px-3.5 pb-2 pt-1">
        {(!columns ? tabs : [all]).map((s) => (
          <button
            key={s.key}
            type="button"
            title={s.key === '__all' ? 'Everything, overdue first, then by due date' : `Tasks labelled @${s.key}`}
            className={cn('chip', (columns ? flat : active.key === s.key) && 'chip-on')}
            onClick={() => {
              if (columns || s.key === '__all') setFlat((v) => (columns ? true : s.key === '__all' ? v : false));
              setTab(s.key);
              if (s.key !== '__all') setFlat(false);
            }}
          >
            {s.label}{s.key !== '__all' && s.rows.length > 0 ? ` · ${s.rows.length}` : ''}
          </button>
        ))}
        {(columns || flat) && size.tier !== 'sm' && size.tier !== 'xs' && (
          <button type="button" title={flat ? 'Back to sections' : 'One list, overdue first'} className={cn('chip ml-auto', flat && 'chip-on')} onClick={() => setFlat((v) => !v)}>
            {flat ? 'Sections' : 'List'}
          </button>
        )}
      </div>
      <div ref={fade} className="scroll-fade min-h-0 flex-1 overflow-auto px-1.5">
        {dated.isPending ? (
          <ListSkeleton rows={4} rowHeight={44} />
        ) : !merged.length ? (
          <EmptyState>
            Nothing to do. {!app && <Link to="/settings/sources" className="underline">Connect Todoist</Link>}
          </EmptyState>
        ) : columns ? (
          <div className="grid h-full gap-3 px-1.5" style={{ gridTemplateColumns: `repeat(${Math.min(sections.length, size.tier === 'lg' ? 4 : 3)}, minmax(0, 1fr))` }}>
            {sections.map((s) => (
              <section key={s.key} className="min-w-0">
                <h4 className="label mb-1 px-2.5">
                  {s.label} <span className="text-ter">{s.rows.length}</span>
                </h4>
                {list(s)}
              </section>
            ))}
          </div>
        ) : (
          list(active)
        )}
      </div>
      {app && size.tier !== 'xs' && (
        <form onSubmit={submitQuickAdd} className="mx-3 mb-3 mt-1.5 flex h-[40px] shrink-0 items-center gap-2.5 rounded-full bg-well pl-4 pr-1 transition-shadow focus-within:shadow-[var(--focus-ring)]">
          <input className="min-w-0 flex-1 bg-transparent text-[13px] text-ink outline-none placeholder:text-ter" placeholder={app === 'gtasks' ? 'Add a task to Google Tasks…' : `Add a task… tomorrow 5pm @${hintLabel}`} value={text} onChange={(e) => setText(e.target.value)} />
          <button type="submit" disabled={!text.trim() || quickAdd.isPending} aria-label="Add task" title={app === 'gtasks' ? 'Add to your default Google Tasks list' : 'Add to Todoist using its natural-language parser: dates, @label (a label that is a section here files it there), #project'} className="grid size-8 place-items-center rounded-full bg-brand text-on-brand transition-[opacity,transform] active:scale-95 disabled:opacity-35">
            <Plus className="size-4" />
          </button>
        </form>
      )}
    </div>
  );
}

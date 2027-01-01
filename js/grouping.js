/* Splits the objects of one type into groups for the object panel: by job,
 * or by kind ("Street lamp 1", "Street lamp 2" -> Street lamp). */

/* What kind of object this is, '' when its data doesn't tell. Taken from the
 * parameter named by the type's `kindBy` in marker-types.json if the object
 * has it, otherwise from its name without the numbering. */
export function objectKind(item, style = {}) {
  const value = item.parameters?.[style.kindBy];
  if (value) {
    return String(value);
  }
  let kind = String(item.name ?? '').trim();
  if (/^0x[0-9a-f]+$/i.test(kind)) {
    return '';   // only an id
  }
  kind = kind
    .replace(/: despawns at .*$/, '')
    .replace(/\s+\d+(?=\s*\([^)]*\)$)/, '')                 // Elephant 1 (lap)
    .replace(/\s+(?=[0-9a-f]*\d)[0-9a-f]{3,}$/, '');         // Platform f5bf
  let previous;
  do {   // TriggerCPU02_002, Cat Patrol07a, CHECK15_
    previous = kind;
    kind = kind.replace(/[\s_-]+$/, '').replace(/(?<!\b(?:and|to)\s*|\d)(?:,? part)?[\s_#-]*\d+[a-z]?$/i, '');
  } while (kind !== previous);
  return kind;
}

const byText = (a, b) => a.localeCompare(b, undefined, { numeric: true });

function groupByJob(items) {
  const jobs = [...new Set(items.map((item) => item.job))]
    .sort((a, b) => !a - !b || byText(a, b));   // objects without a job last
  return jobs.length > 1
    ? jobs.map((job) => ({ label: job || 'No job', items: items.filter((item) => item.job === job) }))
    : null;
}

/* Kinds with a single object are put together in "Other". */
function groupByKind(items) {
  const kinds = new Map();
  items.forEach((item) => {
    const key = item.kind.toLowerCase();
    if (!kinds.has(key)) {
      kinds.set(key, { label: item.kind, items: [] });
    }
    kinds.get(key).items.push(item);
  });
  const groups = [...kinds].filter(([key, group]) => key && group.items.length > 1)
    .map(([, group]) => group)
    .sort((a, b) => byText(a.label, b.label));
  const grouped = new Set(groups.flatMap((group) => group.items));
  const other = items.filter((item) => !grouped.has(item));
  if (groups.length && other.length) {
    groups.push({ label: 'Other', items: other });
  }
  return groups.length > 1 ? groups : null;
}

/* The ways these objects can be grouped, the most useful first:
 * [{ by: 'job' | 'kind', groups: [{ label, items }] }]. Empty when they are
 * all alike or all different. */
export function groupings(items) {
  const job = groupByJob(items);
  const kind = groupByKind(items);
  const result = [job && { by: 'job', groups: job }, kind && { by: 'kind', groups: kind }].filter(Boolean);
  const withJob = items.filter((item) => item.job).length;
  return withJob * 2 >= items.length ? result : result.reverse();
}

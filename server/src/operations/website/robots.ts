/** robots.txt, as RFC 9309 describes it: our own group if there is one, else "*"; the longest matching rule wins. */
export type Allowed = (path: string) => boolean;

export function parseRobots(text: string, agent = 'owlbrainbot'): Allowed {
  const groups: { agents: string[]; rules: { allow: boolean; path: string }[] }[] = [];
  let open: (typeof groups)[number] | null = null;
  for (const raw of text.slice(0, 500_000).split(/\r\n|\r|\n/).slice(0, 5000)) {
    const line = raw.split('#')[0].trim();
    const at = line.indexOf(':');
    if (at < 0) continue;
    const key = line.slice(0, at).trim().toLowerCase(), value = line.slice(at + 1).trim();
    if (key === 'user-agent') {
      if (!open || open.rules.length) groups.push((open = { agents: [], rules: [] }));
      open.agents.push(value.toLowerCase());
    } else if ((key === 'allow' || key === 'disallow') && open) {
      // An empty "Disallow:" allows everything, but it still ends the list of agents.
      open.rules.push({ allow: key === 'allow' || !value, path: (value || '/').slice(0, 500) });
    }
  }
  const mine = groups.filter((g) => g.agents.includes(agent));
  const rules = (mine.length ? mine : groups.filter((g) => g.agents.includes('*'))).flatMap((g) => g.rules);
  return (path) => {
    let best = { length: -1, allow: true };
    for (const r of rules) if (matches(r.path, path) && (r.path.length > best.length || (r.path.length === best.length && r.allow))) best = { length: r.path.length, allow: r.allow };
    return best.allow;
  };
}

/** "*" matches anything and a final "$" means the end. Walks the pieces in order, so it cannot run away. */
function matches(rule: string, path: string): boolean {
  const end = rule.endsWith('$');
  const parts = (end ? rule.slice(0, -1) : rule).split('*');
  if (!path.startsWith(parts[0])) return false;
  let at = parts[0].length;
  for (let i = 1; i < parts.length; i++) {
    if (end && i === parts.length - 1) return path.length - parts[i].length >= at && path.endsWith(parts[i]);
    const hit = path.indexOf(parts[i], at);
    if (hit < 0) return false;
    at = hit + parts[i].length;
  }
  return !end || at === path.length;
}

/**
 * Pieces a school pastes into its own website. Plain links with their looks written inside, so they
 * work anywhere and carry no script. The news box is a frame that shows only what is marked public.
 */
export interface Piece {
  key: 'apply' | 'fees' | 'login' | 'news' | 'jobs' | 'support';
  title: string;
  what: string;
  url: string;
  code: string;
  /** Text on the button, for the preview. */
  button?: string;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const button = (url: string, text: string, color: string) =>
  `<a href="${esc(url)}" target="_blank" rel="noopener" style="display:inline-block;padding:14px 22px;border-radius:12px;background:${color};color:#ffffff;font:600 16px/1.2 Arial,sans-serif;text-decoration:none">${esc(text)}</a>`;

export function pieces(o: { origin: string; slug: string; name: string; color: string; year?: number | null; guardians: string; higher: boolean; learners: string }): Piece[] {
  const color = /^#[0-9a-f]{6}$/i.test(o.color) ? o.color : '#2563eb';
  const slug = encodeURIComponent(o.slug);
  const payer = o.higher ? o.learners : o.guardians;
  const link = (key: Piece['key'], title: string, what: string, path: string, text: string): Piece => ({ key, title, what, url: o.origin + path, code: button(o.origin + path, text, color), button: text });
  const news = `${o.origin}/api/public/embed/${slug}/news`;
  return [
    link('apply', 'Apply button', 'Opens your application form.', `/apply/${slug}`, o.year ? `Apply for ${o.year}` : 'Apply now'),
    link('fees', 'Pay fees', `Takes ${payer} to sign in, where they see the balance and pay.`, '/login?next=%2Fapp', 'Pay fees'),
    link('login', o.higher ? 'Student and staff login' : 'Parent and staff login', 'One link for everyone with an account.', '/login', o.higher ? 'Student & staff login' : 'Parent & staff login'),
    {
      key: 'news', title: 'News and events box', what: 'Updates by itself. Shows only what you mark for the public.', url: news,
      code: `<iframe src="${esc(news)}" title="${esc(`${o.name} news`)}" loading="lazy" sandbox="allow-popups allow-popups-to-escape-sandbox" style="width:100%;height:460px;border:1px solid #e4e9f1;border-radius:12px"></iframe>`,
    },
    link('jobs', 'Job openings', 'Opens your list of open jobs.', `/jobs?school=${slug}`, 'Work with us'),
    link('support', 'Ways to help', 'Opens the things your school needs.', `/support?school=${slug}`, 'Support our school'),
  ];
}

export function messageForWebPerson(name: string, list: Piece[]) {
  return `Hello, please add these to the ${name} website.\n\nPaste each piece of code where it should show (in WordPress use a "Custom HTML" block). They are plain links and one frame, with no scripts and no passwords.\n\n${list.map((p) => `${p.title}\nLink: ${p.url}\nCode:\n${p.code}`).join('\n\n')}\n\nThank you.`;
}

export const HOW: { name: string; steps: string[] }[] = [
  { name: 'WordPress', steps: ['Open the page you want and tap Edit.', 'Tap +, search for “Custom HTML” and add it.', 'Paste the code, then tap Update.'] },
  { name: 'Wix', steps: ['Open your site in the editor.', 'Tap Add, then Embed Code, then Embed HTML.', 'Choose Code, paste it, then tap Update and Publish.'] },
  { name: 'Google Sites', steps: ['Open the page you want.', 'On the right tap Insert, then Embed, then Embed code.', 'Paste the code, tap Next, then Insert and Publish.'] },
];

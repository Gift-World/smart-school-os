import { useCallback, useEffect, useRef, useState } from 'react';
import { clsx } from 'clsx';
import {
  ArrowSquareOut,
  CalendarBlank,
  CalendarPlus,
  ChatCircle,
  DotsThree,
  Flag,
  Globe,
  Image as ImageIcon,
  Link as LinkIcon,
  MapPin,
  Megaphone,
  Question,
  ShareNetwork,
  Sparkle,
  Ticket,
  Trash,
  Trophy,
  UsersThree,
  VideoCamera,
  BookOpen,
  LockSimple,
  PaperPlaneRight,
  Star,
  CheckCircle,
} from '@phosphor-icons/react';
import { api, fieldError } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { Alert, Avatar, Badge, Button, Card, EmptyState, ErrorState, Field, Input, Modal, Select, Skeleton, useToast } from '../ui';
import { emptyJoint, JointFields, JointStrip, type JointDraft } from './joint';
import { ago, Cover, EMOJI, eventWhen, KIND_META, Pill, RichText, SchoolMark, typeShort, type Comment, type Emoji, type Post } from './common';

// ───── Feed
type Kind = Post['kind'] | '';

export function FeedTab({ onOpenSchool, onOpenProfile, school, compose }: { onOpenSchool: (id: string) => void; onOpenProfile?: () => void; school?: string; compose?: Post['kind'] | null }) {
  const { can } = useAuth();
  const [kind, setKind] = useState<Kind>('');
  const [posts, setPosts] = useState<Post[] | null>(null);
  const [listed, setListed] = useState(true);
  const [next, setNext] = useState<number | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const seq = useRef(0);

  const load = useCallback(
    async (offset = 0) => {
      const n = ++seq.current;
      if (offset === 0) setError(null);
      else setLoadingMore(true);
      try {
        const qs = new URLSearchParams({ offset: String(offset), limit: '10', ...(kind ? { kind } : {}), ...(school ? { school } : {}) });
        const res = await api.get<{ listed: boolean; posts: Post[]; nextOffset: number | null }>(`/network/feed?${qs}`);
        if (n !== seq.current) return;
        setListed(res.listed);
        setPosts((p) => (offset === 0 ? res.posts : [...(p ?? []), ...res.posts.filter((x) => !p?.some((y) => y.id === x.id))]));
        setNext(res.nextOffset);
      } catch (e) {
        if (n === seq.current) setError(e as Error);
      } finally {
        setLoadingMore(false);
      }
    },
    [kind, school],
  );
  useEffect(() => {
    setPosts(null);
    load(0);
  }, [load]);

  // Infinite scroll: load the next page when the sentinel comes into view.
  const sentinel = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const el = sentinel.current;
    if (!el || next === null || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver(([e]) => e.isIntersecting && !loadingMore && load(next), { rootMargin: '400px 0px' });
    io.observe(el);
    return () => io.disconnect();
  }, [next, loadingMore, load]);

  const update = (p: Post) => setPosts((ps) => ps?.map((x) => (x.id === p.id ? p : x)) ?? null);
  const remove = (id: string) => setPosts((ps) => ps?.filter((x) => x.id !== id) ?? null);

  return (
    <div className="mx-auto max-w-2xl space-y-4">
      {!school && !listed && (
        <Alert tone="brand" title="Join the conversation">
          Your school isn’t listed in the Owlbrain Network yet, so you can’t see other schools’ posts or share your own.{' '}
          {can('network.manage') && onOpenProfile && (
            <button onClick={onOpenProfile} className="font-semibold text-brand underline underline-offset-4">List your school</button>
          )}
        </Alert>
      )}
      {!school && listed && can('network.manage') && <Composer key={compose ?? 'none'} initial={compose ?? null} onPosted={(p) => setPosts((ps) => [p, ...(ps ?? [])])} />}
      {!school && (
        <div className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1 [scrollbar-width:none]">
          {([['', 'All'], ['event', 'Events'], ['question', 'Questions'], ['resource', 'Resources'], ['achievement', 'Wins'], ['update', 'Updates']] as [Kind, string][]).map(([k, l]) => (
            <Pill key={k || 'all'} active={kind === k} onClick={() => setKind(k)}>{l}</Pill>
          ))}
        </div>
      )}
      {error && !posts ? (
        <ErrorState error={error} onRetry={() => load(0)} />
      ) : !posts ? (
        <FeedSkeleton />
      ) : posts.length === 0 ? (
        <Card>
          <EmptyState
            icon={<Megaphone />}
            title={kind ? 'Nothing here yet' : 'Your feed is quiet'}
            description={
              kind === 'question'
                ? 'Stuck on something? Ask other heads. Someone has probably solved it already.'
                : 'Follow schools in the directory and share your first update. Wins, events and resources all help other schools.'
            }
          />
        </Card>
      ) : (
        <>
          {posts.map((p) => (
            <PostCard key={p.id} post={p} onChange={update} onDeleted={() => remove(p.id)} onOpenSchool={onOpenSchool} />
          ))}
          <div ref={sentinel} />
          {next !== null && (
            <div className="flex justify-center py-2">
              <Button variant="secondary" loading={loadingMore} onClick={() => load(next)}>Load more</Button>
            </div>
          )}
          {next === null && posts.length > 4 && <p className="caption-5 py-4 text-center text-ink-faint">You’re all caught up.</p>}
        </>
      )}
    </div>
  );
}

export function FeedSkeleton({ n = 3 }: { n?: number }) {
  return (
    <div className="space-y-4" role="status" aria-label="Loading posts">
      {Array.from({ length: n }, (_, i) => (
        <div key={i} className="card p-4 sm:p-5">
          <div className="flex items-center gap-3">
            <Skeleton className="h-10 w-10" />
            <div className="flex-1 space-y-2">
              <Skeleton className="h-3 w-40" />
              <Skeleton className="h-3 w-24" />
            </div>
          </div>
          <Skeleton className="mt-4 h-4 w-3/4" />
          <Skeleton className="mt-2 h-3 w-full" />
          <Skeleton className="mt-2 h-3 w-5/6" />
          {i === 0 && <Skeleton className="mt-4 h-40 w-full" />}
        </div>
      ))}
    </div>
  );
}

// ───── Composer
const COMPOSE_KINDS: { key: Post['kind']; label: string; icon: JSX.Element; hint: string }[] = [
  { key: 'update', label: 'Update', icon: <Megaphone weight="duotone" />, hint: 'What’s happening at your school?' },
  { key: 'achievement', label: 'Win', icon: <Trophy weight="duotone" />, hint: 'Celebrate something your learners or staff achieved' },
  { key: 'event', label: 'Event', icon: <CalendarBlank weight="duotone" />, hint: 'Tell other schools what you are hosting and why they should come' },
  { key: 'resource', label: 'Resource', icon: <BookOpen weight="duotone" />, hint: 'Share notes, templates or revision packs other schools can use' },
  { key: 'question', label: 'Ask', icon: <Question weight="duotone" />, hint: 'Ask other heads for advice. Be specific so they can help.' },
];

function Composer({ onPosted, initial }: { onPosted: (p: Post) => void; initial?: Post['kind'] | null }) {
  const { me } = useAuth();
  const toast = useToast();
  const [open, setOpen] = useState(!!initial);
  const [kind, setKind] = useState<Post['kind']>(initial ?? 'update');
  const [f, setF] = useState({ title: '', body: '', linkUrl: '', coverUrl: '', tags: '', visibility: 'network', date: '', time: '09:00', endTime: '', location: '', onlineUrl: '', capacity: '' });
  const [joint, setJoint] = useState<JointDraft>(emptyJoint);
  const [showMore, setShowMore] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const meta = COMPOSE_KINDS.find((k) => k.key === kind)!;
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const reset = () => {
    setF({ title: '', body: '', linkUrl: '', coverUrl: '', tags: '', visibility: 'network', date: '', time: '09:00', endTime: '', location: '', onlineUrl: '', capacity: '' });
    setJoint(emptyJoint);
    setOpen(false);
    setShowMore(false);
    setErr(null);
  };
  const submit = async () => {
    setBusy(true);
    setErr(null);
    try {
      const startsAt = f.date ? new Date(`${f.date}T${f.time || '09:00'}`).toISOString() : undefined;
      const endsAt = f.date && f.endTime ? new Date(`${f.date}T${f.endTime}`).toISOString() : undefined;
      const posterId = kind === 'event' && joint.poster ? (await api.post<{ id: string }>('/network/posters', { image: joint.poster.data })).id : undefined;
      const post = await api.post<Post>('/network/posts', {
        posterId,
        kind,
        title: f.title || undefined,
        body: f.body,
        linkUrl: f.linkUrl || undefined,
        coverUrl: f.coverUrl || undefined,
        tags: f.tags.split(/[,\s]+/).filter(Boolean),
        visibility: f.visibility,
        ...(kind === 'event' ? { event: { startsAt: startsAt ?? '', endsAt, location: f.location || undefined, onlineUrl: f.onlineUrl || undefined, capacity: f.capacity ? Number(f.capacity) : undefined, joint: joint.on ? { name: joint.name || null, schoolLimit: joint.limit ? Number(joint.limit) : null, applyBy: joint.applyBy || null } : undefined } } : {}),
      });
      onPosted(post);
      toast(kind === 'event' ? 'Event published to the network' : 'Posted to the network');
      reset();
    } catch (e) {
      setErr(e);
    } finally {
      setBusy(false);
    }
  };
  const school = me?.institution ? { name: me.institution.name, primaryColor: me.institution.primaryColor } : null;
  const eventErr = fieldError(err, 'event.startsAt') ?? fieldError(err, 'event.location') ?? fieldError(err, 'event.endsAt');

  if (!open)
    return (
      <div className="card p-3 sm:p-4">
        <button onClick={() => setOpen(true)} className="flex w-full items-center gap-3 rounded-xl text-left">
          <SchoolMark school={school} size={40} />
          <span className="flex h-11 flex-1 items-center rounded-full border border-surface-line bg-surface-sunken px-4 text-sm text-ink-faint transition duration-300 ease-out hover:border-ink/20">
            Share an update with other schools…
          </span>
        </button>
        <div className="mt-3 grid grid-cols-5 gap-1">
          {COMPOSE_KINDS.map((k) => (
            <button
              key={k.key}
              onClick={() => { setKind(k.key); setOpen(true); }}
              className="flex flex-col items-center gap-1 rounded-xl px-1 py-2 text-xs font-semibold text-ink-soft transition duration-300 ease-out hover:bg-navy/5 hover:text-ink sm:flex-row sm:justify-center sm:gap-2 [&>svg]:h-5 [&>svg]:w-5"
            >
              {k.icon}
              {k.label}
            </button>
          ))}
        </div>
      </div>
    );

  return (
    <div className="card animate-fade p-4 sm:p-5">
      <div className="flex items-center gap-3">
        <SchoolMark school={school} size={40} />
        <div className="min-w-0 flex-1">
          <p className="body-4 truncate">{me?.institution?.name}</p>
          <p className="caption-5 text-ink-soft">Posting as your school · {me?.user?.fullName.split(' · ')[0]}</p>
        </div>
      </div>
      <div className="-mx-1 mt-4 flex gap-1 overflow-x-auto px-1 [scrollbar-width:none]">
        {COMPOSE_KINDS.map((k) => (
          <button
            key={k.key}
            onClick={() => setKind(k.key)}
            aria-pressed={kind === k.key}
            className={clsx(
              'flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-semibold transition duration-300 ease-out [&>svg]:h-4 [&>svg]:w-4',
              kind === k.key ? 'border-brand bg-brand-soft text-brand' : 'border-surface-line text-ink-soft hover:text-ink',
            )}
          >
            {k.icon}
            {k.label}
          </button>
        ))}
      </div>
      <div className="mt-4 space-y-3">
        {err instanceof Error && !fieldError(err, 'body') && !fieldError(err, 'title') && !eventErr && !fieldError(err, 'linkUrl') && <Alert tone="bad">{err.message}</Alert>}
        {(kind === 'event' || kind === 'resource' || kind === 'question' || kind === 'achievement' || showMore) && (
          <Input value={f.title} onChange={set('title')} maxLength={140} placeholder={kind === 'event' ? 'Event name' : kind === 'question' ? 'Your question in one line' : 'Headline'} error={fieldError(err, 'title')} aria-label="Title" />
        )}
        {fieldError(err, 'title') && <p className="caption-4 -mt-2 text-bad">{fieldError(err, 'title')}</p>}
        <textarea value={f.body} onChange={set('body')} rows={4} maxLength={3000} placeholder={meta.hint} className={clsx('input resize-y', fieldError(err, 'body') && 'input-error')} aria-label="Post text" autoFocus />
        {kind === 'event' && (
          <div className="grid grid-cols-2 gap-2 rounded-2xl bg-surface-sunken p-3 sm:grid-cols-4">
            <Field label="Date" className="col-span-2 sm:col-span-2">
              <Input type="date" value={f.date} onChange={set('date')} />
            </Field>
            <Field label="Starts">
              <Input type="time" value={f.time} onChange={set('time')} />
            </Field>
            <Field label="Ends">
              <Input type="time" value={f.endTime} onChange={set('endTime')} />
            </Field>
            <Field label="Venue" className="col-span-2">
              <Input value={f.location} onChange={set('location')} placeholder="School hall, town" maxLength={200} />
            </Field>
            <Field label="Online link" className="col-span-2 sm:col-span-1">
              <Input value={f.onlineUrl} onChange={set('onlineUrl')} placeholder="https://meet…" />
            </Field>
            <Field label="Places">
              <Input type="number" min={1} value={f.capacity} onChange={set('capacity')} placeholder="Any" inputMode="numeric" />
            </Field>
            {eventErr && <p className="caption-4 col-span-2 text-bad sm:col-span-4">{eventErr}</p>}
          </div>
        )}
        {kind === 'event' && <JointFields v={joint} onChange={setJoint} eventDate={f.date} />}
        {(kind === 'resource' || showMore) && (
          <Field label="Link" error={fieldError(err, 'linkUrl')}>
            <Input value={f.linkUrl} onChange={set('linkUrl')} placeholder="https://…" inputMode="url" />
          </Field>
        )}
        {showMore && (
          <>
            <Field label="Cover image link (optional)" error={fieldError(err, 'coverUrl')} hint="A secure https:// image link">
              <Input value={f.coverUrl} onChange={set('coverUrl')} placeholder="https://…/photo.jpg" inputMode="url" />
            </Field>
            <Field label="Tags" hint="Up to 6, separated by commas, e.g. cbe, grade-9, sports">
              <Input value={f.tags} onChange={set('tags')} placeholder="cbe, grade-9" />
            </Field>
          </>
        )}
        <div className="flex flex-col gap-3 border-t border-surface-line pt-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-2">
            <button type="button" onClick={() => setShowMore((v) => !v)} className="flex h-9 items-center gap-1.5 rounded-xl px-2 text-xs font-semibold text-ink-soft hover:bg-navy/5 hover:text-ink">
              <ImageIcon className="h-4 w-4" /> <LinkIcon className="h-4 w-4" /> {showMore ? 'Fewer options' : 'Photo, link, tags'}
            </button>
            <Select value={f.visibility} onChange={set('visibility')} className="h-9 w-auto py-1 text-xs" aria-label="Who can see this">
              <option value="network">🌍 All network schools</option>
              <option value="connections">🔒 Connected schools</option>
            </Select>
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={reset}>Cancel</Button>
            <Button loading={busy} disabled={!f.body.trim()} onClick={submit}><PaperPlaneRight weight="fill" className="h-4 w-4" /> Post</Button>
          </div>
        </div>
      </div>
    </div>
  );
}

// ───── Post card
export function PostCard({ post, onChange, onDeleted, onOpenSchool, compact, openComments }: { post: Post; onChange: (p: Post) => void; onDeleted: () => void; onOpenSchool: (id: string) => void; compact?: boolean; openComments?: boolean }) {
  const toast = useToast();
  const [showComments, setShowComments] = useState(!!openComments);
  const [menu, setMenu] = useState(false);
  const [reporting, setReporting] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const meta = KIND_META[post.kind];
  const long = post.body.length > 320;

  const react = async (emoji: Emoji) => {
    const next = post.myReaction === emoji ? null : emoji;
    const reactions = { ...post.reactions };
    if (post.myReaction) reactions[post.myReaction] = Math.max(0, reactions[post.myReaction] - 1);
    if (next) reactions[next] += 1;
    const prev = post;
    onChange({ ...post, reactions, myReaction: next }); // optimistic
    try {
      const res = await api.post<{ reactions: Post['reactions']; myReaction: Emoji | null }>(`/network/posts/${post.id}/react`, { emoji: next });
      onChange({ ...post, reactions: res.reactions, myReaction: res.myReaction });
    } catch (e) {
      onChange(prev);
      toast((e as Error).message, 'bad');
    }
  };
  const reallyRemove = async () => {
    setMenu(false);
    if (!confirm('Delete this post for everyone? This cannot be undone.')) return;
    try {
      await fetch(`/api/network/posts/${post.id}`, { method: 'DELETE', credentials: 'same-origin' }).then(async (r) => {
        if (!r.ok) throw new Error((await r.json().catch(() => null))?.error ?? 'Could not delete the post');
      });
      onDeleted();
      toast('Post deleted');
    } catch (e) {
      toast((e as Error).message, 'bad');
    }
  };
  const total = post.reactions.clap + post.reactions.heart + post.reactions.idea;

  return (
    <article className="card overflow-hidden">
      <div className="p-4 sm:p-5">
        <header className="flex items-start gap-3">
          <button onClick={() => post.school && onOpenSchool(post.school.id)} className="shrink-0" aria-label={`Open ${post.school?.name}`}>
            <SchoolMark school={post.school} size={44} />
          </button>
          <div className="min-w-0 flex-1">
            <button onClick={() => post.school && onOpenSchool(post.school.id)} className="body-4 block max-w-full truncate text-left hover:underline">
              {post.school?.name}
            </button>
            <p className="caption-5 truncate text-ink-soft">
              {post.author?.name}
              {post.author?.title ? `, ${post.author.title}` : ''}
            </p>
            <p className="caption-5 mt-0.5 flex items-center gap-1 text-ink-faint">
              {ago(post.createdAt)} ·
              {post.visibility === 'connections' ? (
                <span className="inline-flex items-center gap-1"><LockSimple className="h-3 w-3" /> Connected schools</span>
              ) : (
                <span className="inline-flex items-center gap-1"><Globe className="h-3 w-3" /> Network</span>
              )}
              {post.school?.region && <span className="hidden sm:inline">· {post.school.region}</span>}
            </p>
          </div>
          <span className={clsx('hidden shrink-0 rounded-full px-2.5 py-1 text-[11px] font-semibold sm:inline-flex', meta.tone)}>{meta.label}</span>
          <div className="relative">
            <button onClick={() => setMenu((v) => !v)} className="-mr-2 -mt-1 rounded-lg p-2 text-ink-faint hover:bg-navy/5 hover:text-ink" aria-label="Post options" aria-expanded={menu}>
              <DotsThree weight="bold" className="h-5 w-5" />
            </button>
            {menu && (
              <>
                <div className="fixed inset-0 z-10" onClick={() => setMenu(false)} />
                <div className="absolute right-0 z-20 mt-1 w-48 animate-fade overflow-hidden rounded-xl border border-surface-line bg-white py-1 shadow-pop">
                  {post.school && (
                    <button onClick={() => { setMenu(false); onOpenSchool(post.school!.id); }} className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-surface-sunken">
                      <UsersThree className="h-4 w-4" /> View school
                    </button>
                  )}
                  {post.linkUrl && (
                    <button onClick={() => { setMenu(false); navigator.clipboard?.writeText(post.linkUrl!); toast('Link copied'); }} className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-surface-sunken">
                      <ShareNetwork className="h-4 w-4" /> Copy link
                    </button>
                  )}
                  {post.canDelete && (
                    <button onClick={reallyRemove} className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-bad hover:bg-red-50">
                      <Trash className="h-4 w-4" /> Delete post
                    </button>
                  )}
                  {!post.isMine && (
                    <button onClick={() => { setMenu(false); setReporting(true); }} className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-surface-sunken">
                      <Flag className="h-4 w-4" /> Report post
                    </button>
                  )}
                </div>
              </>
            )}
          </div>
        </header>

        {post.title && <h3 className="title-2 mt-4 font-semibold leading-snug">{post.title}</h3>}
        <RichText text={long && !expanded ? `${post.body.slice(0, 300).trimEnd()}…` : post.body} className={clsx('body-6 text-ink', post.title ? 'mt-1.5' : 'mt-4')} />
        {long && (
          <button onClick={() => setExpanded((v) => !v)} className="caption-3 mt-1 text-ink-soft hover:text-ink">{expanded ? 'Show less' : 'See more'}</button>
        )}
        {post.tags.length > 0 && (
          <div className="mt-3 flex flex-wrap gap-x-2 gap-y-1">
            {post.tags.map((t) => <span key={t} className="caption-4 text-brand">#{t}</span>)}
          </div>
        )}
      </div>

      {post.coverUrl && post.poster && !compact && <a href={post.coverUrl} target="_blank" rel="noreferrer" className="mb-4 block border-y border-surface-line bg-navy/5" aria-label="Open the poster"><Cover src={post.coverUrl} alt={`Poster: ${post.title ?? 'event'}`} className="mx-auto max-h-[28rem] !w-auto !object-contain" /></a>}
      {post.coverUrl && !post.poster && !compact && <Cover src={post.coverUrl} alt="" className="mb-4 max-h-80 border-y border-surface-line" />}
      {post.event?.joint && <JointStrip post={post} onChange={onChange} />}
      {post.event && <EventStrip post={post} onChange={onChange} />}
      {post.kind === 'resource' && post.linkUrl && (
        <a href={post.linkUrl} target="_blank" rel="noopener noreferrer nofollow" className="mx-4 mb-4 flex items-center gap-3 rounded-2xl border border-surface-line bg-surface-sunken p-3 transition duration-300 ease-out hover:border-ink/20 sm:mx-5">
          <span className="rounded-xl bg-growth-soft p-2 text-growth"><BookOpen weight="duotone" className="h-5 w-5" /></span>
          <span className="min-w-0 flex-1">
            <span className="body-5 block truncate">{post.linkUrl.replace(/^https?:\/\//, '').split('/')[0]}</span>
            <span className="caption-5 block truncate text-ink-soft">{post.linkUrl}</span>
          </span>
          <ArrowSquareOut className="h-4 w-4 shrink-0 text-ink-faint" />
        </a>
      )}

      <div className="flex items-center justify-between px-4 pb-2 pt-1 sm:px-5">
        <span className="caption-5 flex items-center gap-1 text-ink-soft">
          {total > 0 && (
            <>
              <span className="flex -space-x-1">{EMOJI.filter((e) => post.reactions[e.key] > 0).map((e) => <span key={e.key} className="text-sm">{e.char}</span>)}</span>
              {total}
            </>
          )}
        </span>
        {post.commentCount > 0 && (
          <button onClick={() => setShowComments(true)} className="caption-5 text-ink-soft hover:text-ink hover:underline">
            {post.commentCount} {post.kind === 'question' ? (post.commentCount === 1 ? 'answer' : 'answers') : post.commentCount === 1 ? 'comment' : 'comments'}
          </button>
        )}
      </div>
      <div className="flex items-center gap-1 border-t border-surface-line px-2 py-1.5 sm:px-3">
        {EMOJI.map((e) => (
          <button
            key={e.key}
            onClick={() => react(e.key)}
            aria-pressed={post.myReaction === e.key}
            aria-label={e.label}
            title={e.label}
            className={clsx(
              'flex h-10 items-center gap-1.5 rounded-xl px-3 text-sm font-semibold transition duration-300 ease-out active:scale-95',
              post.myReaction === e.key ? 'bg-brand-soft text-brand' : 'text-ink-soft hover:bg-navy/5',
            )}
          >
            <span className={clsx('text-base transition-transform duration-300 ease-out', post.myReaction === e.key && 'scale-125')}>{e.char}</span>
            {post.reactions[e.key] > 0 && <span className="tabular-nums">{post.reactions[e.key]}</span>}
          </button>
        ))}
        <button onClick={() => setShowComments((v) => !v)} className="ml-auto flex h-10 items-center gap-1.5 rounded-xl px-3 text-sm font-semibold text-ink-soft transition duration-300 ease-out hover:bg-navy/5">
          <ChatCircle className="h-5 w-5" /> <span className="hidden min-[380px]:inline">{post.kind === 'question' ? 'Answer' : 'Comment'}</span>
        </button>
      </div>
      {(showComments || post.comments.length > 0) && (
        <Comments post={post} expanded={showComments} onExpand={() => setShowComments(true)} onCount={(n) => onChange({ ...post, commentCount: n })} />
      )}
      <ReportModal open={reporting} onClose={() => setReporting(false)} path={`/network/posts/${post.id}/report`} what="post" />
    </article>
  );
}

function EventStrip({ post, onChange }: { post: Post; onChange: (p: Post) => void }) {
  const toast = useToast();
  const ev = post.event!;
  const d = new Date(ev.startsAt);
  const past = new Date(ev.endsAt ?? ev.startsAt).getTime() < Date.now();
  const full = ev.capacity !== null && ev.going >= ev.capacity && ev.myRsvp !== 'going';
  const rsvp = async (status: 'going' | 'interested') => {
    const next = ev.myRsvp === status ? null : status;
    const prev = post;
    const going = ev.going + (next === 'going' ? 1 : 0) - (ev.myRsvp === 'going' ? 1 : 0);
    const interested = ev.interested + (next === 'interested' ? 1 : 0) - (ev.myRsvp === 'interested' ? 1 : 0);
    onChange({ ...post, event: { ...ev, myRsvp: next, going, interested } });
    try {
      const res = await api.post<{ going: number; interested: number; myRsvp: typeof ev.myRsvp }>(`/network/events/${post.id}/rsvp`, { status: next });
      onChange({ ...post, event: { ...ev, ...res } });
      if (next === 'going') toast('You’re going. Add it to your calendar so you don’t forget.');
    } catch (e) {
      onChange(prev);
      toast((e as Error).message, 'bad');
    }
  };
  return (
    <div className="mx-4 mb-4 overflow-hidden rounded-2xl border border-surface-line sm:mx-5">
      <div className="flex gap-3 bg-surface-sunken p-3 sm:gap-4 sm:p-4">
        <div className="flex w-14 shrink-0 flex-col items-center justify-center rounded-xl bg-white py-2 shadow-card">
          <span className="text-[11px] font-bold uppercase tracking-wider text-bad">{new Intl.DateTimeFormat(undefined, { month: 'short' }).format(d)}</span>
          <span className="text-2xl font-semibold leading-none tabular-nums">{d.getDate()}</span>
        </div>
        <div className="min-w-0 flex-1 space-y-1">
          <p className="body-5 flex items-center gap-1.5"><CalendarBlank className="h-4 w-4 shrink-0 text-ink-faint" />{eventWhen(ev.startsAt, ev.endsAt)}</p>
          {ev.location && <p className="caption-5 flex items-start gap-1.5 text-ink-soft"><MapPin className="mt-0.5 h-4 w-4 shrink-0 text-ink-faint" /><span className="break-words">{ev.location}</span></p>}
          {ev.onlineUrl && (
            <a href={ev.onlineUrl} target="_blank" rel="noopener noreferrer nofollow" className="caption-4 flex items-center gap-1.5 text-brand hover:underline">
              <VideoCamera className="h-4 w-4 shrink-0" /> Join online
            </a>
          )}
          <p className="caption-5 flex items-center gap-1.5 text-ink-soft">
            <Ticket className="h-4 w-4 shrink-0 text-ink-faint" />
            <span><span className="font-semibold text-ink">{ev.going}</span> going · {ev.interested} interested{ev.capacity ? ` · ${Math.max(0, ev.capacity - ev.going)} of ${ev.capacity} places left` : ''}</span>
          </p>
        </div>
      </div>
      {past ? (
        <p className="caption-5 border-t border-surface-line px-4 py-2.5 text-ink-faint">This event has taken place.</p>
      ) : (
        <div className="flex flex-wrap items-center gap-2 border-t border-surface-line bg-white p-2.5">
          <Button size="sm" variant={ev.myRsvp === 'going' ? 'primary' : 'secondary'} disabled={full} onClick={() => rsvp('going')}>
            {ev.myRsvp === 'going' ? <CheckCircle weight="fill" className="h-4 w-4" /> : null}
            {full ? 'Full' : ev.myRsvp === 'going' ? 'Going' : 'I’m going'}
          </Button>
          <Button size="sm" variant={ev.myRsvp === 'interested' ? 'primary' : 'secondary'} onClick={() => rsvp('interested')}>
            <Star weight={ev.myRsvp === 'interested' ? 'fill' : 'regular'} className="h-4 w-4" /> Interested
          </Button>
          <a href={`/api/network/events/${post.id}/ics`} className="ml-auto inline-flex h-8 items-center gap-1.5 rounded-xl px-3 text-xs font-semibold text-ink-soft transition duration-300 ease-out hover:bg-navy/5 hover:text-ink">
            <CalendarPlus className="h-4 w-4" /> Add to calendar
          </a>
          {post.isMine && <AttendeesButton postId={post.id} />}
        </div>
      )}
    </div>
  );
}

function AttendeesButton({ postId }: { postId: string }) {
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<any[] | null>(null);
  const [err, setErr] = useState<Error | null>(null);
  useEffect(() => {
    if (!open) return;
    setRows(null);
    api.get<any[]>(`/network/events/${postId}/attendees`).then(setRows, setErr);
  }, [open, postId]);
  return (
    <>
      <Button size="sm" variant="ghost" onClick={() => setOpen(true)}><UsersThree className="h-4 w-4" /> Who’s coming</Button>
      <Modal open={open} onClose={() => setOpen(false)} title="Who’s coming">
        {err ? <Alert tone="bad">{err.message}</Alert> : !rows ? <div className="space-y-2">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-12" />)}</div> : rows.length === 0 ? (
          <EmptyState icon={<Ticket />} title="No RSVPs yet" description="Share the event in a chat with heads you know." />
        ) : (
          <ul className="divide-y divide-surface-line">
            {rows.map((r, i) => (
              <li key={i} className="flex items-center gap-3 py-3">
                <SchoolMark school={r.school} size={36} />
                <div className="min-w-0 flex-1">
                  <p className="body-5 truncate">{r.person?.name ?? 'Staff member'}</p>
                  <p className="caption-5 truncate text-ink-soft">{r.school?.name}</p>
                </div>
                <Badge tone={r.status === 'going' ? 'ok' : 'neutral'}>{r.status === 'going' ? 'Going' : 'Interested'}</Badge>
              </li>
            ))}
          </ul>
        )}
      </Modal>
    </>
  );
}

// ───── Comments
function Comments({ post, expanded, onExpand, onCount }: { post: Post; expanded: boolean; onExpand: () => void; onCount: (n: number) => void }) {
  const { me } = useAuth();
  const toast = useToast();
  const [items, setItems] = useState<Comment[] | null>(null);
  const [text, setText] = useState('');
  const [replyTo, setReplyTo] = useState<Comment | null>(null);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLTextAreaElement | null>(null);
  useEffect(() => {
    if (!expanded) return;
    api.get<Comment[]>(`/network/posts/${post.id}/comments`).then(setItems, () => setItems([]));
  }, [expanded, post.id]);
  const count = (list: Comment[]) => list.reduce((n, c) => n + 1 + (c.replies?.length ?? 0), 0);
  const send = async () => {
    const body = text.trim();
    if (!body) return;
    setBusy(true);
    try {
      const c = await api.post<Comment>(`/network/posts/${post.id}/comments`, { body, parentId: replyTo?.id });
      const next = replyTo
        ? (items ?? []).map((x) => (x.id === (replyTo.parentId ?? replyTo.id) ? { ...x, replies: [...(x.replies ?? []), c] } : x))
        : [...(items ?? []), { ...c, replies: [] }];
      setItems(next);
      onCount(count(next));
      setText('');
      setReplyTo(null);
    } catch (e) {
      toast((e as Error).message, 'bad');
    } finally {
      setBusy(false);
    }
  };
  const remove = async (c: Comment) => {
    if (!confirm('Remove this comment?')) return;
    const r = await fetch(`/api/network/comments/${c.id}`, { method: 'DELETE', credentials: 'same-origin' });
    if (!r.ok) return toast((await r.json().catch(() => null))?.error ?? 'Could not remove the comment', 'bad');
    const next = (items ?? []).filter((x) => x.id !== c.id).map((x) => ({ ...x, replies: x.replies?.filter((y) => y.id !== c.id) }));
    setItems(next);
    onCount(count(next));
  };
  const list = expanded ? items : post.comments;
  const school = me?.institution ? { name: me.institution.name, primaryColor: me.institution.primaryColor } : null;

  return (
    <div className="border-t border-surface-line bg-surface-sunken/60 px-4 py-3 sm:px-5">
      {expanded && !items ? (
        <div className="space-y-3 py-1">{[0, 1].map((i) => <Skeleton key={i} className="h-14" />)}</div>
      ) : (
        <ul className="space-y-3">
          {(list ?? []).map((c) => (
            <li key={c.id}>
              <CommentBubble c={c} onReply={expanded ? () => { setReplyTo(c); input.current?.focus(); } : undefined} onDelete={expanded && c.canDelete ? () => remove(c) : undefined} />
              {!!c.replies?.length && (
                <ul className="ml-10 mt-2 space-y-2 border-l-2 border-surface-line pl-3">
                  {c.replies.map((r) => (
                    <li key={r.id}><CommentBubble c={r} small onReply={() => { setReplyTo(c); input.current?.focus(); }} onDelete={r.canDelete ? () => remove(r) : undefined} /></li>
                  ))}
                </ul>
              )}
            </li>
          ))}
        </ul>
      )}
      {!expanded && post.commentCount > post.comments.length && (
        <button onClick={onExpand} className="caption-3 mt-3 text-ink-soft hover:text-ink">View all {post.commentCount} {post.kind === 'question' ? 'answers' : 'comments'}</button>
      )}
      {expanded && (
        <div className="mt-3">
          {replyTo && (
            <p className="caption-5 mb-1 flex items-center gap-2 text-ink-soft">
              Replying to {replyTo.author?.name}
              <button onClick={() => setReplyTo(null)} className="font-semibold text-ink hover:underline">Cancel</button>
            </p>
          )}
          <div className="flex items-end gap-2">
            <SchoolMark school={school} size={32} className="mb-1 hidden min-[380px]:inline-flex" />
            <textarea
              ref={input}
              value={text}
              rows={1}
              maxLength={1500}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  send();
                }
              }}
              placeholder={post.kind === 'question' ? 'Share what worked for your school…' : 'Add a comment…'}
              className="input min-h-[40px] flex-1 resize-none rounded-2xl"
              aria-label="Write a comment"
            />
            <Button size="md" className="h-10 w-10 shrink-0 !px-0" loading={busy} disabled={!text.trim()} onClick={send} aria-label="Send comment">
              {!busy && <PaperPlaneRight weight="fill" className="h-4 w-4" />}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

function CommentBubble({ c, small, onReply, onDelete }: { c: Comment; small?: boolean; onReply?: () => void; onDelete?: () => void }) {
  return (
    <div className="flex gap-2">
      <SchoolMark school={c.school} size={small ? 26 : 32} />
      <div className="min-w-0 flex-1">
        <div className="rounded-2xl rounded-tl-md bg-white px-3 py-2 shadow-card">
          <p className="caption-3 truncate">
            {c.author?.name} <span className="font-normal text-ink-faint">· {c.school?.name}</span>
          </p>
          <RichText text={c.body} className="body-6 mt-0.5 text-ink" />
        </div>
        <div className="caption-5 mt-1 flex gap-3 pl-3 text-ink-faint">
          <span>{ago(c.createdAt)}</span>
          {onReply && <button onClick={onReply} className="font-semibold hover:text-ink">Reply</button>}
          {onDelete && <button onClick={onDelete} className="font-semibold hover:text-bad">Remove</button>}
        </div>
      </div>
    </div>
  );
}

// ───── Report
export function ReportModal({ open, onClose, path, what, extra }: { open: boolean; onClose: () => void; path: string; what: string; extra?: Record<string, unknown> }) {
  const toast = useToast();
  const [reason, setReason] = useState('inappropriate');
  const [details, setDetails] = useState('');
  const [busy, setBusy] = useState(false);
  const send = async () => {
    setBusy(true);
    try {
      await api.post(path, { reason, details: details || undefined, ...extra });
      toast(`Thanks. The ${what} has been reported for review.`);
      onClose();
      setDetails('');
    } catch (e) {
      toast((e as Error).message, 'bad');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open={open} onClose={onClose} title={`Report this ${what}`}>
      <div className="space-y-4">
        <p className="body-6 text-ink-soft">Reports go to the leaders of the school responsible{what === 'conversation' ? ' and the Owlbrain team' : ''}. The other school is not told who reported.</p>
        <Field label="What’s wrong?">
          <Select value={reason} onChange={(e) => setReason(e.target.value)}>
            <option value="inappropriate">Inappropriate for schools</option>
            <option value="spam">Spam or advertising</option>
            <option value="misleading">Misleading or false</option>
            <option value="harassment">Harassment</option>
            <option value="other">Something else</option>
          </Select>
        </Field>
        <Field label="Details (optional)">
          <textarea value={details} onChange={(e) => setDetails(e.target.value)} rows={3} maxLength={500} className="input" />
        </Field>
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button variant="danger" loading={busy} onClick={send}><Flag className="h-4 w-4" /> Report</Button>
        </div>
      </div>
    </Modal>
  );
}

// ───── Events
export function EventsTab({ onOpenSchool, onCompose }: { onOpenSchool: (id: string) => void; onCompose?: () => void }) {
  const [events, setEvents] = useState<Post[] | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const [filter, setFilter] = useState<'all' | 'mine' | 'hosting'>('all');
  const load = useCallback(() => api.get<Post[]>('/network/events').then(setEvents, setError), []);
  useEffect(() => {
    load();
  }, [load]);
  if (error) return <ErrorState error={error} onRetry={load} />;
  const shown = events?.filter((e) => (filter === 'mine' ? e.event?.myRsvp : filter === 'hosting' ? e.isMine : true));
  return (
    <div className="mx-auto max-w-2xl space-y-4">
      <div className="flex items-center justify-between gap-2">
        <div className="-mx-4 flex gap-2 overflow-x-auto px-4 [scrollbar-width:none]">
          <Pill active={filter === 'all'} onClick={() => setFilter('all')} count={events?.length}>Upcoming</Pill>
          <Pill active={filter === 'mine'} onClick={() => setFilter('mine')} count={events?.filter((e) => e.event?.myRsvp).length}>My RSVPs</Pill>
          <Pill active={filter === 'hosting'} onClick={() => setFilter('hosting')} count={events?.filter((e) => e.isMine).length}>Hosting</Pill>
        </div>
        {onCompose && <Button size="sm" className="hidden sm:inline-flex" onClick={onCompose}><Sparkle className="h-4 w-4" /> Host an event</Button>}
      </div>
      {!shown ? (
        <FeedSkeleton n={2} />
      ) : shown.length === 0 ? (
        <Card>
          <EmptyState
            icon={<CalendarBlank />}
            title={filter === 'mine' ? 'You haven’t RSVPed yet' : filter === 'hosting' ? 'You’re not hosting anything' : 'No upcoming events'}
            description={filter === 'hosting' || filter === 'all' ? 'Host a sports day, open day or workshop and invite schools across the network.' : 'Find an event below and tap “I’m going”.'}
            action={onCompose && filter !== 'mine' ? <Button onClick={onCompose}>Host an event</Button> : undefined}
          />
        </Card>
      ) : (
        shown.map((p) => <PostCard key={p.id} post={p} onChange={(x) => setEvents((es) => es?.map((e) => (e.id === x.id ? x : e)) ?? null)} onDeleted={() => setEvents((es) => es?.filter((e) => e.id !== p.id) ?? null)} onOpenSchool={onOpenSchool} />)
      )}
    </div>
  );
}

export { typeShort };

/** One post with its comments open (from a notification or a shared link). */
export function PostView({ id, onBack, onOpenSchool }: { id: string; onBack: () => void; onOpenSchool: (id: string) => void }) {
  const [post, setPost] = useState<Post | null>(null);
  const [error, setError] = useState<Error | null>(null);
  useEffect(() => {
    setPost(null);
    api.get<Post>(`/network/posts/${id}`).then(setPost, setError);
  }, [id]);
  return (
    <div className="mx-auto max-w-2xl">
      <button onClick={onBack} className="mb-4 inline-flex items-center gap-2 rounded-xl px-2 py-1.5 text-sm font-semibold text-ink-soft hover:bg-navy/5 hover:text-ink">← Back</button>
      {error ? (
        <Card><EmptyState icon={<Megaphone />} title="This post isn’t available" description="It may have been deleted, or it is shared with connected schools only." /></Card>
      ) : !post ? (
        <FeedSkeleton n={1} />
      ) : (
        <PostCard post={post} onChange={setPost} onDeleted={onBack} onOpenSchool={onOpenSchool} openComments />
      )}
    </div>
  );
}

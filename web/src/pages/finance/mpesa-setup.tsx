import { useEffect, useState } from 'react';
import { clsx } from 'clsx';
import { CheckCircle2, AlertTriangle, Info } from '../../components/icons';
import { Alert, Badge, Button, Card, CopyField, ErrorState, Field, Input, PasswordInput, Select, Spinner, Toggle, useToast } from '../../components/ui';
import { useApi } from '../../lib/hooks';
import { api, fieldError } from '../../lib/api';
import { fmtDate, fmtTime } from '../../lib/format';
import { useT } from '../../lib/i18n';

/** Finance → M-Pesa setup: the school's own paybill / till and Daraja keys. Secrets are never shown again. */
export function MpesaSetupTab() {
  const t = useT();
  const toast = useToast();
  const { data, error, loading, reload } = useApi<any>('/finance/mpesa/settings');
  const [form, setForm] = useState<any>(null);
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<{ tone: 'ok' | 'bad'; text: string } | null>(null);
  const [sim, setSim] = useState({ account: '', amount: '1000' });
  useEffect(() => {
    if (data && !form)
      setForm({
        shortcode: data.shortcode ?? '', shortcodeType: data.shortcodeType, storeNumber: data.storeNumber ?? '', environment: data.environment,
        consumerKey: '', consumerSecret: '', passkey: '', accountRule: data.accountRule, rejectUnknownAccounts: data.rejectUnknownAccounts, wholeAmounts: data.wholeAmounts,
      });
  }, [data, form]);
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (loading && !data) return <Spinner />;
  if (!form) return <Spinner />;
  const set = (k: string, v: unknown) => setForm((f: any) => ({ ...f, [k]: v }));
  const run = async (what: string, fn: () => Promise<void>) => {
    setBusy(what); setErr(null);
    try {
      await fn();
    } catch (e) {
      setErr(e);
      if (!fieldError(e, 'shortcode') && !fieldError(e, 'storeNumber')) toast((e as Error).message, 'bad');
    } finally {
      setBusy(null);
    }
  };
  const save = () =>
    run('save', async () => {
      await api.put('/finance/mpesa/settings', form);
      setForm((f: any) => ({ ...f, consumerKey: '', consumerSecret: '', passkey: '' }));
      setNote(null);
      reload();
      toast(t('mpesa.saved'));
    });
  const test = () =>
    run('test', async () => {
      const r = await api.post<any>('/finance/mpesa/settings/test', {});
      setNote({ tone: r.ok ? 'ok' : 'bad', text: r.ok ? t('mpesa.testOk') : `${t('mpesa.testFail')}: ${r.message}` });
      reload();
    });
  const register = () =>
    run('register', async () => {
      const r = await api.post<any>('/finance/mpesa/settings/register', {});
      setNote(r.ok ? null : { tone: 'bad', text: t('mpesa.registerFail', { message: r.message }) });
      reload();
    });
  const simulate = () =>
    run('sim', async () => {
      const r = await api.post<any>('/finance/mpesa/simulate-c2b', { account: sim.account, amount: Number(sim.amount) });
      toast(r.matched ? t('mpesa.simMatched') : t('mpesa.simUnmatched'));
    });
  const manage = data.canManage;
  const secretField = (k: 'consumerKey' | 'consumerSecret' | 'passkey', label: string) => (
    <Field label={label} hint={data[k].set ? `${t('mpesa.saved4', { last4: data[k].last4 })} · ${t('mpesa.keepHint')}` : t('mpesa.notSet')}>
      <PasswordInput value={form[k]} onChange={(e) => set(k, e.target.value)} autoComplete="off" disabled={!manage} placeholder={data[k].set ? `••••${data[k].last4}` : ''} />
    </Field>
  );
  const modeTone = data.mode === 'school' ? 'ok' : data.mode === 'platform' ? 'brand' : 'warn';
  return (
    <div className="grid gap-5 lg:grid-cols-3">
      <div className="space-y-5 lg:col-span-2">
        <Card title={t('mpesa.title')} subtitle={t('mpesa.intro')}>
          <div className="space-y-4 p-4 sm:p-5">
            <Badge tone={modeTone as any}>{t(`mpesa.mode.${data.mode}` as any)}</Badge>
            {!manage && <Alert tone="brand">{t('mpesa.viewOnly')}</Alert>}
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label={t('mpesa.shortcode')} error={fieldError(err, 'shortcode')}>
                <Input inputMode="numeric" value={form.shortcode} onChange={(e) => set('shortcode', e.target.value.replace(/\D/g, ''))} disabled={!manage} />
              </Field>
              <Field label={t('mpesa.type')}>
                <Select value={form.shortcodeType} onChange={(e) => set('shortcodeType', e.target.value)} disabled={!manage}>
                  <option value="paybill">{t('mpesa.paybill')}</option>
                  <option value="till">{t('mpesa.till')}</option>
                </Select>
              </Field>
              {form.shortcodeType === 'till' && (
                <Field label={t('mpesa.store')} hint={t('mpesa.storeHint')} error={fieldError(err, 'storeNumber')}>
                  <Input inputMode="numeric" value={form.storeNumber} onChange={(e) => set('storeNumber', e.target.value.replace(/\D/g, ''))} disabled={!manage} />
                </Field>
              )}
              <Field label={t('mpesa.env')}>
                <Select value={form.environment} onChange={(e) => set('environment', e.target.value)} disabled={!manage}>
                  <option value="sandbox">{t('mpesa.sandbox')}</option>
                  <option value="production">{t('mpesa.production')}</option>
                </Select>
              </Field>
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              {secretField('consumerKey', t('mpesa.key'))}
              {secretField('consumerSecret', t('mpesa.secret'))}
              <div className="sm:col-span-2">{secretField('passkey', t('mpesa.passkey'))}</div>
            </div>
            <Field label={t('mpesa.rule')}>
              <Select value={form.accountRule} onChange={(e) => set('accountRule', e.target.value)} disabled={!manage}>
                <option value="admission">{t('mpesa.rule.admission')}</option>
                <option value="admission_or_name">{t('mpesa.rule.admission_or_name')}</option>
              </Select>
            </Field>
            <Toggle checked={form.rejectUnknownAccounts} onChange={(v) => set('rejectUnknownAccounts', v)} label={t('mpesa.reject')} description={t('mpesa.rejectHint')} disabled={!manage} />
            <Toggle checked={form.wholeAmounts} onChange={(v) => set('wholeAmounts', v)} label={t('mpesa.whole')} description={t('mpesa.wholeHint')} disabled={!manage} />
            {manage && (
              <div className="flex justify-end">
                <Button loading={busy === 'save'} disabled={!form.shortcode} onClick={save}>{t('mpesa.save')}</Button>
              </div>
            )}
          </div>
        </Card>
      </div>
      <div className="space-y-5">
        <Card title={t('mpesa.register')} subtitle={t('mpesa.registerHint')}>
          <div className="space-y-3 p-4 sm:p-5">
            {note && <Alert tone={note.tone}>{note.text}</Alert>}
            <p className={clsx('flex items-start gap-2 text-sm', data.test?.ok ? 'text-growth' : 'text-ink-soft')}>
              {data.test?.ok ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" /> : <Info className="mt-0.5 h-4 w-4 shrink-0" />}
              <span>
                {data.test ? `${data.test.ok ? t('mpesa.testOk') : t('mpesa.testFail')} · ${t('mpesa.lastTest', { when: `${fmtDate(data.test.at)} ${fmtTime(data.test.at)}` })}` : t('mpesa.testFail')}
              </span>
            </p>
            <p className={clsx('flex items-start gap-2 text-sm', data.registered ? 'text-growth' : 'text-ink-soft')}>
              {data.registered ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" /> : <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />}
              <span>{data.registered ? t('mpesa.registered', { when: `${fmtDate(data.registered.at)} ${fmtTime(data.registered.at)}`, name: data.registered.by ?? '—' }) : t('mpesa.notRegistered')}</span>
            </p>
            {manage && (
              <div className="flex flex-wrap gap-2">
                <Button variant="secondary" size="sm" loading={busy === 'test'} disabled={!data.consumerKey.set || !data.consumerSecret.set} onClick={test}>{t('mpesa.test')}</Button>
                <Button size="sm" loading={busy === 'register'} disabled={!data.complete} onClick={register}>{t('mpesa.register')}</Button>
              </div>
            )}
          </div>
        </Card>
        {manage && data.urls && (
          <Card title={t('mpesa.urls')} subtitle={t('mpesa.urlsHint')}>
            <div className="space-y-3 p-4 sm:p-5">
              {(['confirmation', 'validation', 'stk'] as const).map((k) => (
                <div key={k}>
                  <p className="label mb-1">{t(`mpesa.url.${k}` as any)}</p>
                  <CopyField value={data.urls[k]} />
                </div>
              ))}
            </div>
          </Card>
        )}
        {data.mode !== 'school' || data.environment === 'sandbox' ? (
          <Card title={t('mpesa.simulate')} subtitle={t('mpesa.simulateHint')}>
            <div className="space-y-3 p-4 sm:p-5">
              <Field label={t('mpesa.simAccount')}><Input value={sim.account} onChange={(e) => setSim({ ...sim, account: e.target.value })} placeholder="ADM 2284" /></Field>
              <Field label={t('mpesa.simAmount')}><Input inputMode="numeric" value={sim.amount} onChange={(e) => setSim({ ...sim, amount: e.target.value.replace(/\D/g, '') })} /></Field>
              <Button size="sm" variant="secondary" loading={busy === 'sim'} disabled={!sim.amount} onClick={simulate}>{t('mpesa.simSend')}</Button>
            </div>
          </Card>
        ) : null}
      </div>
    </div>
  );
}

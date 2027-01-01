import { useToast } from '@/ezhub/toast';
import { Skeleton } from '@/components/ui/skeleton';
/**
 * Private-club edition of the original CatalogPage. Keep its PageHeader,
 * searchable table, Cover, solid two-column GameEditor and save/delete workflow.
 * The local worker deliberately accepts only vetted launcher identities and
 * visibility; it cannot execute remote paths or arbitrary launch commands.
 */
import { useEffect, useRef, useState, type FormEvent } from 'react';
import clsx from 'clsx';
import { clubApi } from '@/api';
import { describe } from '@/errors';
import { CheckIcon, SearchIcon } from '@/icons';
import { Badge, Button, Field, Input, Note, PageHeader, Section, Table, Toggle } from '@/ui';
import { OwnerPage } from '@/pages/ownerKit';
import { Cover } from '@/pages/catalogCover';

type Catalog = Awaited<ReturnType<typeof clubApi.homeApps>>;
type Item = Catalog['items'][number];
const categoryLabel = (category: string): string =>
  category === 'browser' ? 'Браузер' : category === 'tool' ? 'Лаунчер' : category;
const matches = (item: Item, query: string): boolean =>
  [item.title, item.exe, categoryLabel(item.category)].some((value) => value.toLocaleLowerCase().includes(query));

/** Original card editor: the approved preset supplies executable, title and category. */
function HomeGameEditor({
  game,
  choices,
  busy,
  error,
  onSave,
  onCancel,
}: {
  game: Item | null;
  choices: Item[];
  busy: boolean;
  error: string;
  onSave: (item: Item, enabled: boolean) => Promise<void>;
  onCancel: () => void;
}): JSX.Element {
  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState(game?.id ?? '');
  const [enabled, setEnabled] = useState(game?.enabled ?? true);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const selected = game ?? choices.find((item) => item.id === selectedId);
  const rows = choices.filter((item) => matches(item, query.trim().toLocaleLowerCase()));
  const save = (event: FormEvent): void => {
    event.preventDefault();
    if (selected && !busy && (game ? enabled !== game.enabled : enabled)) void onSave(selected, enabled);
  };

  return (
    <Section variant="solid" title={game ? 'Игра · ' + game.title : 'Новая игра'}>
      <form className="flex min-w-0 flex-col gap-5" onSubmit={save}>
        <div className="grid grid-cols-1 gap-6 md:grid-cols-[minmax(0,1fr)_8.5rem]">
          <div className="grid grid-cols-1 items-start gap-x-5 gap-y-4 lg:grid-cols-2">
            {!game && (
              <div className="flex min-w-0 flex-col gap-2 lg:col-span-2">
                <Field label="Выберите игру или лаунчер">
                  <span className="relative">
                    <SearchIcon size={16} className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-muted"/>
                    <Input type="search" className="pl-10" aria-label="Поиск доступной игры" value={query}
                      placeholder="Поиск по названию…" onChange={(event) => setQuery(event.target.value)}/>
                  </span>
                </Field>
                <div role="group" aria-label="Доступные приложения" className="grid gap-2 sm:grid-cols-2">
                  {rows.map((item) => (
                    <button type="button" key={item.id} aria-pressed={selectedId === item.id}
                      className={clsx('focus-ring flex min-w-0 items-center gap-3 rounded-md border px-3 py-2 text-left transition-colors',
                        selectedId === item.id ? 'border-accent/70 bg-accent/10' : 'border-accent/10 bg-bg/40 hover:bg-text/[0.04]')}
                      disabled={busy} onClick={() => setSelectedId(item.id)}>
                      <Cover src={null} className="h-12 w-8 rounded-[6px]"/>
                      <span className="min-w-0 flex-1">
                        <strong className="block break-words text-sm text-hi">{item.title}</strong>
                        <span className="block truncate font-mono text-xs text-muted">{item.exe}</span>
                      </span>
                      {selectedId === item.id && <CheckIcon size={18} className="shrink-0 text-accent"/>}
                    </button>
                  ))}
                  {rows.length === 0 && (
                    <p className="text-sm text-muted sm:col-span-2">
                      {choices.length ? 'Ничего не найдено. Измените поисковый запрос.' : 'Все проверенные приложения уже добавлены в каталог.'}
                    </p>
                  )}
                </div>
              </div>
            )}
            {selected && (
              <>
                <Field label="Название" hint="Из проверенного пресета.">
                  <Input aria-label="Название игры" value={selected.title} readOnly/>
                </Field>
                <Field label="Как запускается">
                  <Input value="Программа (.exe)" readOnly/>
                </Field>
                <Field label="Исполняемый файл на игровых ПК" hint="Путь установки определяет локальный агент.">
                  <Input className="font-mono" aria-label="Исполняемый файл" value={selected.exe} readOnly/>
                </Field>
                <Field label="Категория">
                  <Input value={categoryLabel(selected.category)} readOnly/>
                </Field>
                {game && (
                  <div className="flex flex-col gap-2 lg:col-span-2">
                    <Toggle label="Показывать в каталоге игрока" checked={enabled} onChange={setEnabled} disabled={busy}/>
                    <p className="text-xs text-muted">Скрытие карточки блокирует запуск через клубный каталог; локальные файлы не удаляются.</p>
                  </div>
                )}
              </>
            )}
          </div>
          <div className="flex flex-col gap-2">
            <span className="label-sm">Обложка</span>
            <Cover src={null} className="aspect-[2/3] w-full rounded-md"/>
            {selected && <p className="text-center text-sm font-semibold text-hi">{selected.title}</p>}
            <p className="text-center text-xs text-muted">Оригинальный значок берётся с игрового ПК.</p>
          </div>
        </div>
        <p className="text-xs leading-relaxed text-muted">
          Только проверенные приложения: удалённые команды и произвольные пути не добавляются.
          Для других игр администратор может создать на игровом ПК ярлык в защищённой общей папке «Приложения».
        </p>
        {error && <Note tone="err">{error}</Note>}
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-accent/[0.08] pt-4">
          {game ? (
            confirmDelete ? (
              <span className="flex flex-wrap items-center gap-1">
                <span className="mr-1 text-sm text-muted">Убрать игру из каталога?</span>
                <Button type="button" variant="danger" size="sm" disabled={busy} onClick={() => void onSave(game, false)}>Удалить</Button>
                <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => setConfirmDelete(false)}>Отмена</Button>
              </span>
            ) : (
              <Button type="button" variant="tertiary" disabled={busy} onClick={() => setConfirmDelete(true)}>Удалить</Button>
            )
          ) : <span/>}
          <div className="ml-auto flex flex-wrap gap-2">
            <Button type="button" variant="ghost" disabled={busy} onClick={onCancel}>Отменить</Button>
            <Button type="submit" variant="primary" disabled={busy || !selected || (!!game && enabled === game.enabled)}>
              {busy ? 'Сохраняем…' : game ? 'Сохранить' : 'Добавить игру'}
            </Button>
          </div>
        </div>
      </form>
    </Section>
  );
}

export function HomeCatalogPage({pcs=[],stale=false}:{pcs?:import("@/api").HallPc[];stale?:boolean}): JSX.Element {
  const toast=useToast();
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('');
  const [gameEdit, setGameEdit] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  // Immediate guard covers double clicks before React commits the disabled state.
  const request = useRef(false);

  async function load(): Promise<void> {
    try {
      setCatalog(await clubApi.homeApps());
      setError('');
    } catch (err) {
      setError(describe(err));
    }
  }

  useEffect(() => { void load(); }, []);
  const enabled = catalog?.items.filter((item) => item.enabled) ?? [];
  const categories = [...new Set(enabled.map(item => item.category))];
  const rows = enabled.filter(item => (!category || item.category === category) && matches(item, query.trim().toLocaleLowerCase()));
  const choices = catalog?.items.filter((item) => !item.enabled) ?? [];
  const game = gameEdit && gameEdit !== 'new' ? enabled.find((item) => item.id === gameEdit) ?? null : null;
  const open = (id: string): void => { setGameEdit(id); setError(''); setNotice(''); };

  async function save(item: Item, visible: boolean): Promise<void> {
    if (request.current || !catalog) return;
    request.current = true;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const next = await clubApi.saveHomeApp(item.id, visible, catalog.version);
      setCatalog(next);
      setGameEdit(null);
      setNotice(visible ? 'Игра добавлена в каталог.' : 'Игра убрана из каталога.');toast(visible?'Игра добавлена':'Игра удалена из каталога','success',item.title);
    } catch (err) {
      const message = describe(err);
      await load();
      setError(message);toast('Не удалось изменить каталог','error');
    } finally {
      request.current = false;
      setBusy(false);
    }
  }

  const inventory=new Map<string,import("@/api").ClubInventoryItem>();
  for(const pc of pcs)for(const item of pc.clubInventory??[])inventory.set(item.kind+':'+item.id,item);
  const inventoryRows=[...inventory.values()].filter(i=>i.title.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())).sort((a,b)=>a.kind===b.kind?a.title.localeCompare(b.title):a.kind==='game'?-1:1);
  return (
    <OwnerPage>
      <PageHeader title="Каталог приложений и игр" caption="Настройка клуба" actions={
        <div className="flex flex-wrap items-center gap-2">
          <span className="relative">
            <SearchIcon size={16} className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-muted"/>
            <Input type="search" className="w-full max-w-72 pl-10" aria-label="Поиск игр" placeholder="Поиск" value={query}
              onChange={(event) => setQuery(event.target.value)}/>
          </span>
          <select aria-label="Категория каталога" className="h-11 rounded-md border border-input bg-card px-2 text-sm"
            value={category} onChange={event=>setCategory(event.target.value)}>
            <option value="">Все категории</option>
            {categories.map(value=><option key={value} value={value}>{categoryLabel(value)}</option>)}
          </select>
          <Button variant="primary" disabled={!catalog || busy} onClick={() => open('new')}>Добавить игру</Button>
        </div>
      }/>
      {error && !(gameEdit === 'new' || game) && <Note tone="err">{error}</Note>}
      {notice && <Note role="status" tone="ok">{notice}</Note>}
      {catalog === null && error && <Button variant="secondary" onClick={() => void load()}>Повторить</Button>}
      {(gameEdit === 'new' || game) && (
        <HomeGameEditor key={gameEdit} game={game} choices={choices} busy={busy} error={error}
          onSave={save} onCancel={() => { setGameEdit(null); setError(''); }}/>
      )}
      <Section title="Единый каталог · наличие на ПК" bodyClassName="p-3">
        <p className="mb-3 text-xs text-muted">Только проверенные записи агента; отсутствие отчёта не означает, что игра не установлена. Данные офлайн-ПК помечены как устаревшие.</p>
        {stale&&<Note tone="err">Нет актуальной связи с сервером; сведения могут быть устаревшими.</Note>}
        {inventoryRows.length? <div className="overflow-x-auto"><table className="w-full min-w-[530px] text-left text-sm">
          <thead><tr className="border-b border-accent/15"><th className="p-2">Название</th>{[1,2,3,4,5].map(n=><th key={n} className="p-2 text-center">EZ{n}</th>)}</tr></thead>
          <tbody>{inventoryRows.map(item=><tr key={item.kind+':'+item.id} className="border-b border-accent/10"><td className="p-2 font-medium">{item.title}<span className="block text-xs text-muted">{item.kind==='game'?'Игра':'Приложение'}</span></td>
            {[1,2,3,4,5].map(n=>{const pc=pcs.find(p=>p.approved&&p.number===n),value=pc?.clubInventory?.find(i=>i.kind===item.kind&&i.id===item.id)?.installed;
              const unknown=stale||!pc||pc.status==='offline'||value==null;return <td key={n} className="p-2 text-center"><span title={stale||pc?.status==='offline'?'Последний отчёт устарел':value===true?'Установка подтверждена':value===false?'Отсутствие подтверждено':'Нет подтверждённых данных'} className={unknown?'text-muted':value?'text-success':'text-danger-ink'}>{unknown?'—':value?'Есть':'Нет'}</span></td>})}</tr>)}</tbody>
        </table></div>:<p className="p-3 text-sm text-muted">Пока нет отчётов об установках от Agent 1.1. После обновления игровых ПК данные появятся автоматически.</p>}
      </Section>
      <Section bodyClassName="p-2">
        {catalog === null ? <div role="status" aria-label="Загрузка каталога" className="grid gap-2 p-2"><Skeleton className="h-9 w-full"/><Skeleton className="h-9 w-full"/></div> : (
          <Table rows={rows} rowKey={(item) => item.id} empty="Игры не найдены" columns={[
            {key:'pos',title:'№',width:'3rem',num:true,render:(item) => <span className="text-muted">{enabled.indexOf(item)+1}</span>},
            {key:'cover',title:'Обложка',width:'4rem',render:() => <Cover src={null} className="h-12 w-8 rounded-[6px]"/>},
            {key:'title',title:'Название',render:(item) => (
              <button type="button" className="focus-ring -mx-1.5 rounded-md px-1.5 py-1 text-left font-medium text-hi hover:bg-text/[0.04]"
                title="Изменить" disabled={busy} onClick={() => open(item.id)}>
                {item.title}<span className="mt-0.5 block font-mono text-[11.5px] font-normal text-muted">{item.exe}</span>
              </button>
            )},
            {key:'launcher',title:'Запуск',render:() => <span className="text-dim">Отдельно (.exe)</span>},
            {key:'category',title:'Категория',render:(item) => <span className="text-dim">{categoryLabel(item.category)}</span>},
            {key:'visible',title:'В каталоге',render:() => <Badge tone="accent">Показывается</Badge>},
            {key:'edit',title:'',width:'6.5rem',render:(item) => (
              <Button variant="ghost" size="sm" disabled={busy} onClick={() => open(item.id)}>Изменить</Button>
            )},
          ]}/>
        )}
      </Section>
    </OwnerPage>
  );
}
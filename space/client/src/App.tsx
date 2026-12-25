// 「天人の忠言」初版: 忠言一覧（検索・絞り込み・詳細）と
// このスペースについての2タブ。SPEC.md に従い、お気に入りと
// 思い出しクイズは実装しない。
//
// 画像は getstate に含めず、カードが表示領域に入った時点で
// getimage により遅延取得する。取得済みはモジュールレベルの
// キャッシュに保持し、検索の絞り込みや一覧への復帰で再取得しない。

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { SafeAreaTopScrim } from "@hatch/space-sdk/client";
import { api, type ApiResponse } from "./api";

type Entry = ApiResponse<typeof api, "getstate">["entries"][number];
type Slot = Entry["slot"];

const SLOT_LABEL: Record<Slot, string> = {
  morning: "朝の便",
  noon: "昼の便",
  evening: "夕の便",
};

const WEEKDAY = ["日", "月", "火", "水", "木", "金", "土"];

function formatDate(date: string): string {
  const [y = 1970, m = 1, d = 1] = date.split("-").map(Number);
  const weekday = WEEKDAY[new Date(Date.UTC(y, m - 1, d)).getUTCDay()] ?? "";
  return `${y}年${m}月${d}日（${weekday}）`;
}

// --- 画像の遅延取得とキャッシュ -------------------------------------------

const imageCache = new Map<number, Promise<string | null>>();

function fetchImage(episode: number): Promise<string | null> {
  const cached = imageCache.get(episode);
  if (cached) return cached;
  const promise = api
    .getimage({ episode })
    .then((res) => {
      // 画像URLが取れなかった結果はキャッシュに残さず、次回表示で再取得する。
      if (!res.imageUrl) imageCache.delete(episode);
      return res.imageUrl;
    })
    .catch(() => {
      // 失敗はキャッシュに残さず、次回表示で再試行できるようにする。
      imageCache.delete(episode);
      return null;
    });
  imageCache.set(episode, promise);
  return promise;
}

/**
 * hasImage の回だけ、要素が表示領域に入った時点で画像を取得する。
 * eager=true（詳細）では表示と同時に取得する。
 */
function useLazyImage(episode: number, hasImage: boolean, eager: boolean) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!hasImage) return;
    let cancelled = false;
    const load = () => {
      void fetchImage(episode).then((imageUrl) => {
        if (cancelled) return;
        if (imageUrl) setUrl(imageUrl);
        else setFailed(true);
      });
    };
    if (eager) {
      load();
      return () => {
        cancelled = true;
      };
    }
    const el = ref.current;
    if (!el || typeof IntersectionObserver === "undefined") {
      load();
      return () => {
        cancelled = true;
      };
    }
    const observer = new IntersectionObserver(
      (records) => {
        if (records.some((r) => r.isIntersecting)) {
          observer.disconnect();
          load();
        }
      },
      { rootMargin: "200px" },
    );
    observer.observe(el);
    return () => {
      cancelled = true;
      observer.disconnect();
    };
  }, [episode, hasImage, eager]);

  return { ref, url, failed };
}

// --- 本文の描画（段落・改行・Markdown式リンク・ルビ） ---------------------

/**
 * 「藺相如（りんしょうじょ）」形式の読みがなをルビとして描く。
 * 漢字列の直後にひらがなだけの括弧が続く場合に限るため、
 * 通常の括弧書き（説明や注記）はそのまま残る。
 */
const RUBY_PATTERN = /([\u3400-\u9fff々]{1,10})（([ぁ-んー]{1,24})）/g;

function renderRuby(text: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  let lastIndex = 0;
  let index = 0;
  for (const match of text.matchAll(RUBY_PATTERN)) {
    const [whole, base, reading] = match;
    const start = match.index;
    if (start > lastIndex) nodes.push(text.slice(lastIndex, start));
    nodes.push(
      <ruby key={`${keyPrefix}-ruby${index}`} className="[ruby-position:over]">
        {base}
        <rt className="text-[0.55em] font-normal text-[var(--dim)]">{reading}</rt>
      </ruby>,
    );
    index += 1;
    lastIndex = start + whole.length;
  }
  if (lastIndex < text.length) nodes.push(text.slice(lastIndex));
  return nodes;
}

/** [表示文](https://…) 形式のリンクだけを実リンクにし、残りはルビ付き文字として描く。 */
function renderInline(text: string, keyPrefix: string, ruby: boolean): ReactNode[] {
  const plain = (segment: string, segmentKey: string): ReactNode[] =>
    ruby ? renderRuby(segment, segmentKey) : [segment];
  const nodes: ReactNode[] = [];
  let rest = text;
  let index = 0;
  while (rest.length > 0) {
    const open = rest.indexOf("[");
    const close = open >= 0 ? rest.indexOf("](", open) : -1;
    if (open < 0 || close < 0) {
      nodes.push(...plain(rest, `${keyPrefix}-tail${index}`));
      break;
    }
    // URL 内の括弧（維基文庫のURLなど）に対応するため、括弧の対応を数える。
    let depth = 1;
    let end = close + 2;
    while (end < rest.length && depth > 0) {
      const ch = rest[end];
      if (ch === "(") depth += 1;
      else if (ch === ")") depth -= 1;
      if (depth > 0) end += 1;
    }
    const label = rest.slice(open + 1, close);
    const url = rest.slice(close + 2, end);
    if (depth !== 0 || !/^https?:\/\//.test(url) || label.length === 0) {
      nodes.push(...plain(rest.slice(0, open + 1), `${keyPrefix}-pre${index}`));
      rest = rest.slice(open + 1);
      continue;
    }
    if (open > 0) nodes.push(...plain(rest.slice(0, open), `${keyPrefix}-seg${index}`));
    nodes.push(
      <a
        key={`${keyPrefix}-${index}`}
        href={url}
        target="_blank"
        rel="noreferrer"
        className="text-[var(--accent)] underline decoration-[var(--gold)] underline-offset-4"
      >
        {plain(label, `${keyPrefix}-label${index}`)}
      </a>,
    );
    index += 1;
    rest = rest.slice(end + 1);
  }
  return nodes;
}

function RichText({ text, className, ruby = true }: { text: string; className?: string; ruby?: boolean }) {
  const paragraphs = text.split(/\n{2,}/).filter((p) => p.trim().length > 0);
  return (
    <div className={className}>
      {paragraphs.map((paragraph, i) => (
        <p key={i} className={i > 0 ? "mt-3" : undefined}>
          {paragraph.split("\n").map((line, j) => (
            <span key={j}>
              {j > 0 && <br />}
              {renderInline(line, `p${i}l${j}`, ruby)}
            </span>
          ))}
        </p>
      ))}
    </div>
  );
}

// --- 検索 -----------------------------------------------------------------

/** カタカナをひらがなに寄せて、読みの検索を表記ゆれに強くする。 */
function normalizeForSearch(text: string): string {
  return text
    .toLowerCase()
    .replace(/[ァ-ヶ]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0x60));
}

function matchesQuery(entry: Entry, normalizedQuery: string): boolean {
  if (!normalizedQuery) return true;
  const haystack = normalizeForSearch(
    [entry.idiom, entry.reading, entry.source, entry.characterName, entry.meaning].join("\n"),
  );
  return haystack.includes(normalizedQuery);
}

// --- 部品 -----------------------------------------------------------------

function EpisodeSeal({ episode, large }: { episode: number; large?: boolean }) {
  return (
    <span
      className={`font-mincho inline-flex shrink-0 items-center rounded-[4px] bg-[var(--seal)] font-semibold text-[var(--on-seal)] ${
        large ? "px-2.5 py-1 text-base" : "px-2 py-0.5 text-sm"
      }`}
    >
      第{episode}回
    </span>
  );
}

function CardThumbnail({ entry }: { entry: Entry }) {
  const { ref, url } = useLazyImage(entry.episode, entry.hasImage, false);
  if (!entry.hasImage) return null;
  return (
    <div
      ref={ref}
      className="h-24 w-24 shrink-0 overflow-hidden rounded-[10px] bg-[var(--surface-alt)] sm:h-32 sm:w-32"
      aria-hidden="true"
    >
      {url && (
        <img
          src={url}
          alt=""
          className="h-full w-full object-cover"
          loading="lazy"
          draggable={false}
        />
      )}
    </div>
  );
}

function EntryCard({
  entry,
  isLatest,
  onOpen,
}: {
  entry: Entry;
  isLatest: boolean;
  onOpen: (episode: number) => void;
}) {
  return (
    <article
      className={`relative rounded-[var(--radius)] border bg-[var(--surface)] p-4 shadow-[0_1px_3px_rgba(28,39,51,0.08)] sm:p-5 ${
        isLatest ? "border-[var(--gold)]" : "border-[var(--border)]"
      }`}
    >
      <button
        type="button"
        aria-label={`第${entry.episode}回 ${entry.idiom}の詳細を開く`}
        onClick={() => onOpen(entry.episode)}
        className="absolute inset-0 h-full w-full rounded-[var(--radius)]"
      />
      <div className="pointer-events-none flex gap-4">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
            <EpisodeSeal episode={entry.episode} />
            {isLatest && (
              <span className="text-xs font-semibold tracking-wide text-[var(--gold)]">最新</span>
            )}
            <span className="text-sm text-[var(--dim)]">
              {formatDate(entry.date)}・{SLOT_LABEL[entry.slot]}
            </span>
          </div>
          <h2
            className={`font-mincho mt-2 font-semibold text-[var(--text)] ${
              isLatest ? "text-3xl sm:text-4xl" : "text-2xl sm:text-3xl"
            }`}
          >
            {entry.idiom}
            <span className="ml-2 align-middle font-sans text-sm font-normal whitespace-nowrap text-[var(--dim)]">
              （{entry.reading}）
            </span>
          </h2>
          <p className="mt-1.5 line-clamp-2 text-base leading-relaxed text-[var(--text)]">
            {entry.meaning}
          </p>
          {entry.characterName && (
            <p className="mt-2 text-sm text-[var(--accent)]">登場：{entry.characterName}</p>
          )}
        </div>
        <CardThumbnail entry={entry} />
      </div>
    </article>
  );
}

function Section({
  label,
  children,
  emphasized,
}: {
  label: string;
  children: ReactNode;
  emphasized?: boolean;
}) {
  return (
    <section className="mt-7">
      <h3 className="font-mincho flex items-center gap-3 text-lg font-semibold text-[var(--accent)]">
        <span aria-hidden="true" className="h-px w-6 bg-[var(--gold)]" />
        ［{label}］
      </h3>
      <div
        className={
          emphasized
            ? "mt-3 rounded-[var(--radius)] bg-[var(--surface-alt)] p-4 sm:p-5"
            : "mt-2.5"
        }
      >
        {children}
      </div>
    </section>
  );
}

function DetailImage({ entry }: { entry: Entry }) {
  const { ref, url, failed } = useLazyImage(entry.episode, entry.hasImage, true);
  if (!entry.hasImage) return null;
  return (
    <div ref={ref} className="mt-5">
      {url ? (
        <img
          src={url}
          alt={
            entry.characterName
              ? `${entry.characterName}が登場する「${entry.idiom}」の場面`
              : `「${entry.idiom}」の場面`
          }
          className="w-full rounded-[var(--radius)] border border-[var(--border)]"
          draggable={false}
        />
      ) : (
        <div className="flex aspect-[4/3] w-full items-center justify-center rounded-[var(--radius)] bg-[var(--surface-alt)] text-sm text-[var(--dim)]">
          {failed ? "画像を読み込めませんでした" : "画像を読み込み中…"}
        </div>
      )}
      {entry.characterName && (
        <p className="mt-2 text-center text-sm text-[var(--dim)]">登場：{entry.characterName}</p>
      )}
    </div>
  );
}

function EntryDetail({ entry, onBack }: { entry: Entry; onBack: () => void }) {
  const bodyClass = "text-base leading-[1.9] text-[var(--text)]";
  return (
    <div>
      <button
        type="button"
        onClick={onBack}
        className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface)] px-4 py-2 text-sm font-medium text-[var(--accent)]"
      >
        <span aria-hidden="true">←</span> 忠言一覧へ戻る
      </button>

      <div className="mt-5 flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <EpisodeSeal episode={entry.episode} large />
        <span className="text-sm text-[var(--dim)]">
          {formatDate(entry.date)}・{SLOT_LABEL[entry.slot]}
        </span>
      </div>
      <h2 className="font-mincho mt-3 text-4xl font-semibold text-[var(--text)] sm:text-5xl">
        {entry.idiom}
      </h2>
      <p className="mt-1.5 text-base text-[var(--dim)]">（{entry.reading}）</p>

      <DetailImage entry={entry} />

      <Section label="意味">
        <RichText text={entry.meaning} className={bodyClass} />
      </Section>
      <Section label="故事">
        <RichText text={entry.story} className={bodyClass} />
      </Section>
      <Section label="出典">
        <RichText text={entry.source} className={bodyClass} />
        {entry.originalText && (
          <div className="mt-4 rounded-[10px] bg-[var(--surface-alt)] p-4">
            <p className="text-sm font-semibold text-[var(--accent)]">原文</p>
            <RichText
              ruby={false}
              text={entry.originalText}
              className="font-mincho mt-1.5 text-base leading-[1.9] text-[var(--text)]"
            />
          </div>
        )}
        {entry.sourceNote && (
          <div className="mt-4">
            <p className="text-sm font-semibold text-[var(--accent)]">注記</p>
            <RichText text={entry.sourceNote} className={`mt-1.5 ${bodyClass}`} />
          </div>
        )}
      </Section>
      {entry.usage && (
        <Section label="使い方">
          <RichText text={entry.usage} className={bodyClass} />
        </Section>
      )}
      <Section label="天人の忠言" emphasized>
        <RichText
          text={entry.advice}
          className="font-mincho text-lg leading-[1.9] text-[var(--text)]"
        />
      </Section>
      {entry.question && (
        <Section label="貴方への一問">
          <div className="rounded-[var(--radius)] border border-[var(--gold)] p-4 sm:p-5">
            <RichText text={entry.question} className={bodyClass} />
          </div>
        </Section>
      )}

      <div className="mt-10 flex justify-center">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface)] px-5 py-2.5 text-sm font-medium text-[var(--accent)]"
        >
          <span aria-hidden="true">←</span> 忠言一覧へ戻る
        </button>
      </div>
    </div>
  );
}

function AboutTab({ total }: { total: number | null }) {
  const bodyClass = "text-base leading-[1.9] text-[var(--text)]";
  return (
    <div>
      <p className={bodyClass}>
        中国の故事成語を、天人の忠言とともに1日3回届ける定期便の記録である。
        {total !== null && `現在、全${total}回分を収録している。`}
        カードを開くと、意味・故事・出典・使い方・天人の忠言・貴方への一問の全文が読める。
      </p>
      <Section label="配信について">
        <ul className={`list-none space-y-1.5 ${bodyClass}`}>
          <li>
            <span className="font-semibold text-[var(--accent)]">朝の便 7:00</span>
            ― 学び・日常。散歩の前後でも読みやすいよう、特に簡潔に。
          </li>
          <li>
            <span className="font-semibold text-[var(--accent)]">昼の便 12:00</span>
            ― 勝負・仕事。
          </li>
          <li>
            <span className="font-semibold text-[var(--accent)]">夕の便 17:00</span>
            ― 人生・逆境・人間関係。
          </li>
        </ul>
        <p className={`mt-3 text-sm text-[var(--dim)]`}>
          時刻はいずれも Asia/Tokyo。使った成語は通常配信では繰り返さない。
        </p>
      </Section>
      <Section label="画像について">
        <p className={bodyClass}>
          各回には、故事の中心場面を描くドット絵風の画像を1枚添える。登場するのは東方Projectのキャラクター1人だけ。
          画像は1回だけ生成し、開いて確認もリテイクもしない。多少おかしくても、そのまま使う。
          画像が無い回（過去回など）は、文字だけのカードとして表示される。
        </p>
      </Section>
      <Section label="登録について">
        <p className={bodyClass}>
          配信本文と画像は、配信と同じrunの中でこのスペースへ全文登録される。
          後から別の担当を起こして同期させる仕組みは作らない。登録に失敗しても配信自体は止めず、
          必要になった場合は手動で対応する。
        </p>
      </Section>
      <Section label="探し方">
        <p className={bodyClass}>
          忠言一覧の検索ボックスで、故事成語・読み・出典・登場キャラクター・意味の部分一致検索ができる。
          「画像あり」のチップで、画像のある回だけに絞り込める。
        </p>
      </Section>
    </div>
  );
}

// --- 本体 -----------------------------------------------------------------

type Tab = "list" | "about";
type Chip = "all" | "image";

export function App() {
  const [tab, setTab] = useState<Tab>("list");
  const [query, setQuery] = useState("");
  const [chip, setChip] = useState<Chip>("all");
  const [selectedEpisode, setSelectedEpisode] = useState<number | null>(null);
  const listScrollY = useRef(0);

  const state = useQuery({
    queryKey: ["entries"],
    queryFn: () => api.getstate({}),
  });
  const entries = useMemo(() => state.data?.entries ?? [], [state.data]);
  const latestEpisode = entries.length > 0 ? Math.max(...entries.map((e) => e.episode)) : null;

  const filtered = useMemo(() => {
    const normalized = normalizeForSearch(query.trim());
    return entries.filter(
      (entry) => (chip === "all" || entry.hasImage) && matchesQuery(entry, normalized),
    );
  }, [entries, query, chip]);

  const selected =
    selectedEpisode !== null
      ? (entries.find((e) => e.episode === selectedEpisode) ?? null)
      : null;

  useEffect(() => {
    if (selectedEpisode !== null) {
      window.scrollTo({ top: 0 });
    } else if (tab === "list") {
      window.scrollTo({ top: listScrollY.current });
    }
  }, [selectedEpisode, tab]);

  const openDetail = (episode: number) => {
    listScrollY.current = window.scrollY;
    setSelectedEpisode(episode);
  };
  const backToList = () => setSelectedEpisode(null);
  const switchTab = (next: Tab) => {
    if (next === "list" && tab !== "list") listScrollY.current = 0;
    setTab(next);
    setSelectedEpisode(null);
    window.scrollTo({ top: 0 });
  };

  const filtering = query.trim().length > 0 || chip !== "all";

  return (
    <div className="min-h-screen bg-[var(--bg)]">
      <SafeAreaTopScrim backgroundColor="var(--bg)" />

      <header className="sticky top-0 z-10 border-b border-[var(--border)] bg-[var(--bg)]/95 pt-safe backdrop-blur">
        <div className="mx-auto w-full max-w-3xl px-4 pb-3">
          <nav aria-label="タブ" className="flex gap-2 pt-3">
            {(
              [
                ["list", "忠言一覧"],
                ["about", "このスペースについて"],
              ] as [Tab, string][]
            ).map(([value, label]) => (
              <button
                key={value}
                type="button"
                aria-pressed={tab === value}
                onClick={() => switchTab(value)}
                className={`font-mincho rounded-full px-4 py-2 text-base font-semibold ${
                  tab === value
                    ? "bg-[var(--accent)] text-[var(--on-accent)]"
                    : "border border-[var(--border)] bg-[var(--surface)] text-[var(--dim)]"
                }`}
              >
                {label}
              </button>
            ))}
          </nav>

          {tab === "list" && selectedEpisode === null && (
            <>
              <div className="relative mt-3">
                <input
                  type="search"
                  aria-label="故事成語・読み・出典・登場キャラクター・意味で検索"
                  placeholder="成語・読み・出典・キャラクター・意味で検索"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  className="w-full rounded-full border border-[var(--border)] bg-[var(--surface)] py-2.5 pl-4 pr-11 text-base text-[var(--text)] placeholder:text-[var(--dim)]"
                />
                {query && (
                  <button
                    type="button"
                    aria-label="検索をクリア"
                    onClick={() => setQuery("")}
                    className="absolute right-1.5 top-1/2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full text-lg text-[var(--dim)]"
                  >
                    ×
                  </button>
                )}
              </div>
              <div className="mt-2.5 flex items-center gap-2">
                {(
                  [
                    ["all", "すべて"],
                    ["image", "画像あり"],
                  ] as [Chip, string][]
                ).map(([value, label]) => (
                  <button
                    key={value}
                    type="button"
                    aria-pressed={chip === value}
                    onClick={() => setChip(value)}
                    className={`rounded-full px-3.5 py-1.5 text-sm font-medium ${
                      chip === value
                        ? "bg-[var(--seal)] text-[var(--on-seal)]"
                        : "border border-[var(--border)] bg-[var(--surface)] text-[var(--dim)]"
                    }`}
                  >
                    {label}
                  </button>
                ))}
                {state.data && (
                  <span className="ml-auto text-sm text-[var(--dim)]">
                    {filtering ? `${filtered.length}回が見つかりました` : `全${entries.length}回`}
                  </span>
                )}
              </div>
            </>
          )}
        </div>
      </header>

      <main className="mx-auto w-full max-w-3xl px-4 pb-safe">
        <div className="py-5 pb-10">
          {tab === "about" ? (
            <AboutTab total={state.data ? entries.length : null} />
          ) : state.isPending ? (
            <p className="py-16 text-center text-base text-[var(--dim)]">読み込み中…</p>
          ) : state.error ? (
            <div className="py-16 text-center">
              <p className="text-base text-[var(--text)]">忠言を読み込めませんでした。</p>
              <button
                type="button"
                onClick={() => void state.refetch()}
                className="mt-4 rounded-full bg-[var(--accent)] px-5 py-2.5 text-sm font-medium text-[var(--on-accent)]"
              >
                再読み込み
              </button>
            </div>
          ) : selectedEpisode !== null ? (
            selected ? (
              <EntryDetail entry={selected} onBack={backToList} />
            ) : (
              <div className="py-16 text-center">
                <p className="text-base text-[var(--text)]">この回は見つかりませんでした。</p>
                <button
                  type="button"
                  onClick={backToList}
                  className="mt-4 rounded-full border border-[var(--border)] bg-[var(--surface)] px-5 py-2.5 text-sm font-medium text-[var(--accent)]"
                >
                  忠言一覧へ戻る
                </button>
              </div>
            )
          ) : entries.length === 0 ? (
            <p className="py-16 text-center text-base text-[var(--dim)]">
              まだ忠言が登録されていません。次の便をお楽しみに。
            </p>
          ) : filtered.length === 0 ? (
            <div className="py-16 text-center">
              <p className="text-base text-[var(--text)]">
                {chip === "image" && !query.trim()
                  ? "画像のある回はまだありません。"
                  : `「${query.trim()}」に合う回は見つかりませんでした。`}
              </p>
              <button
                type="button"
                onClick={() => {
                  setQuery("");
                  setChip("all");
                }}
                className="mt-4 rounded-full border border-[var(--border)] bg-[var(--surface)] px-5 py-2.5 text-sm font-medium text-[var(--accent)]"
              >
                絞り込みを解除
              </button>
            </div>
          ) : (
            <div className="flex flex-col gap-3.5">
              {filtered.map((entry) => (
                <EntryCard
                  key={entry.episode}
                  entry={entry}
                  isLatest={entry.episode === latestEpisode}
                  onOpen={openDetail}
                />
              ))}
            </div>
          )}
        </div>
      </main>
    </div>
  );
}

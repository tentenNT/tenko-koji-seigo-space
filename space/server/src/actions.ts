// Actions for 「天人の忠言」(SPEC.md 初版: 一覧と検索のみ)。
//
// 公開アクションは次の5つだけ:
//   addentry    … 配信runがその回を全文登録する（episode 一意・冪等）
//   getstate    … 一覧表示用に全レコードを返す（画像本体は含めず hasImage のみ）
//   getimage    … episode 指定でその回の画像だけを返す（カード表示時の遅延取得用）
//   updateentry … 誤りの訂正用（渡された項目だけ更新）
//   deleteentry … 誤登録・検証用レコードの削除用
//
// 画像は `image` 項目にファイル参照 {"$file": "<パス>"} で渡すと、
// ランタイムが base64 文字列に置き換えて届ける。受け取った画像は
// ctx.blobs に所有し、DB には blob キーだけを保持する。
// favorite は初版では保持のみ: 受け付けても既定値 false のままとし、
// 画面表示と togglefavorite は後続実装とする。

import { defineAction, z, type ActionsModule, type Ctx } from "@hatch/space-sdk";
import { desc, eq } from "drizzle-orm";
import * as schema from "./schema";

const episodeField = z.number().int().min(0).max(1000000);
const dateField = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "date は YYYY-MM-DD 形式で渡してください");
const slotField = z.enum(["morning", "noon", "evening"]);
const requiredText = (max: number) => z.string().trim().min(1).max(max);
const optionalText = (max: number) => z.string().max(max).default("");
// 画像本体（base64）。ファイル参照 {"$file": "<パス>"} で渡す。
const imageField = z.string().max(16000000).nullable().default(null);

const entryOut = z.object({
  episode: z.number(),
  date: z.string(),
  slot: slotField,
  idiom: z.string(),
  reading: z.string(),
  meaning: z.string(),
  story: z.string(),
  source: z.string(),
  originalText: z.string(),
  sourceNote: z.string(),
  usage: z.string(),
  advice: z.string(),
  question: z.string(),
  characterName: z.string(),
  imageFileName: z.string(),
  hasImage: z.boolean(),
  favorite: z.boolean(),
  createdAt: z.string(),
});

type EntryRow = typeof schema.entries.$inferSelect;

function toOut(row: EntryRow): z.infer<typeof entryOut> {
  return {
    episode: row.episode,
    date: row.date,
    slot: row.slot,
    idiom: row.idiom,
    reading: row.reading,
    meaning: row.meaning,
    story: row.story,
    source: row.source,
    originalText: row.originalText,
    sourceNote: row.sourceNote,
    usage: row.usage,
    advice: row.advice,
    question: row.question,
    characterName: row.characterName,
    imageFileName: row.imageFileName,
    hasImage: row.imageBlobKey !== null,
    favorite: row.favorite === 1,
    createdAt: row.createdAt.toISOString(),
  };
}

// --- 画像の保存 -----------------------------------------------------------

const MAX_IMAGE_BYTES = 9000000;

function sniffImageMime(bytes: Uint8Array): string | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  if (
    bytes.length >= 4 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return "image/png";
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 && // R
    bytes[1] === 0x49 && // I
    bytes[2] === 0x46 && // F
    bytes[3] === 0x46 && // F
    bytes[8] === 0x57 && // W
    bytes[9] === 0x45 && // E
    bytes[10] === 0x42 && // B
    bytes[11] === 0x50 // P
  ) {
    return "image/webp";
  }
  if (
    bytes.length >= 4 &&
    bytes[0] === 0x47 && // G
    bytes[1] === 0x49 && // I
    bytes[2] === 0x46 && // F
    bytes[3] === 0x38 // 8
  ) {
    return "image/gif";
  }
  return null;
}

async function storeImage(ctx: Ctx, episode: number, base64: string): Promise<string> {
  const clean = base64.replace(/^data:[^;]+;base64,/, "").replace(/\s/g, "");
  let bytes: Uint8Array;
  try {
    bytes = Uint8Array.from(atob(clean), (c) => c.charCodeAt(0));
  } catch {
    throw new Error("画像データを読み取れませんでした（base64 または $file 参照で渡してください）");
  }
  if (bytes.length === 0 || bytes.length > MAX_IMAGE_BYTES) {
    throw new Error("画像は9MB以下にしてください");
  }
  const mimeType = sniffImageMime(bytes);
  if (!mimeType) {
    throw new Error("画像は JPEG / PNG / WebP / GIF で渡してください");
  }
  const ext =
    mimeType === "image/png"
      ? "png"
      : mimeType === "image/webp"
        ? "webp"
        : mimeType === "image/gif"
          ? "gif"
          : "jpg";
  const key = `entry-images/episode-${episode}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}.${ext}`;
  await ctx.blobs.put(key, bytes, { contentType: mimeType });
  return key;
}

async function deleteBlobBestEffort(ctx: Ctx, key: string | null): Promise<void> {
  if (!key) return;
  await ctx.blobs.delete(key).catch(() => undefined);
}

async function findEntry(ctx: Ctx, episode: number): Promise<EntryRow | undefined> {
  const [row] = await ctx
    .db<typeof schema>()
    .select()
    .from(schema.entries)
    .where(eq(schema.entries.episode, episode))
    .limit(1);
  return row;
}

// --- アクション -----------------------------------------------------------

export const Actions = {
  addentry: defineAction({
    description:
      "1回分の忠言を全文登録する。episode が既存なら新規作成せず {ok, episode, created:false} を返す（冪等）。画像がある回は image にファイル参照 {\"$file\": \"<パス>\"} を渡し、characterName と imageFileName も添える。戻り値は短い確認だけ。",
    request: z.object({
      episode: episodeField,
      date: dateField,
      slot: slotField,
      idiom: requiredText(100),
      reading: requiredText(200),
      meaning: requiredText(2000),
      story: requiredText(20000),
      source: requiredText(5000),
      originalText: optionalText(5000),
      sourceNote: optionalText(5000),
      usage: optionalText(5000),
      advice: requiredText(20000),
      question: optionalText(5000),
      characterName: optionalText(200),
      imageFileName: optionalText(500),
      image: imageField,
      // 初版では保持のみ。受け付けても false のままにする。
      favorite: z.boolean().default(false),
    }),
    response: z.object({
      ok: z.literal(true),
      episode: z.number(),
      created: z.boolean(),
    }),
    async handler(ctx, args) {
      const existing = await findEntry(ctx, args.episode);
      if (existing) {
        return { ok: true as const, episode: args.episode, created: false };
      }
      const imageBlobKey = args.image ? await storeImage(ctx, args.episode, args.image) : null;
      const inserted = await ctx
        .db<typeof schema>()
        .insert(schema.entries)
        .values({
          episode: args.episode,
          date: args.date,
          slot: args.slot,
          idiom: args.idiom,
          reading: args.reading,
          meaning: args.meaning,
          story: args.story,
          source: args.source,
          originalText: args.originalText,
          sourceNote: args.sourceNote,
          usage: args.usage,
          advice: args.advice,
          question: args.question,
          characterName: args.characterName,
          imageFileName: args.imageFileName,
          imageBlobKey,
          favorite: 0,
        })
        .onConflictDoNothing()
        .returning({ episode: schema.entries.episode });
      if (inserted.length === 0) {
        // 同時登録で先を越された場合。保存した画像は孤立させない。
        await deleteBlobBestEffort(ctx, imageBlobKey);
        return { ok: true as const, episode: args.episode, created: false };
      }
      ctx.invalidateQueries();
      return { ok: true as const, episode: args.episode, created: true };
    },
  }),

  getstate: defineAction({
    description:
      "一覧表示用に全レコードを新しい回から順に返す。画像本体は含めず hasImage のみ含める（画像は getimage で回ごとに取得する）。画面表示時のみ使い、配信runでは呼ばない。",
    request: z.object({
      // 将来のページネーション用。省略時は全件。
      limit: z.number().int().positive().max(10000).optional(),
      offset: z.number().int().min(0).optional(),
    }),
    response: z.object({ entries: z.array(entryOut) }),
    async handler(ctx, args) {
      const rows = await ctx
        .db<typeof schema>()
        .select()
        .from(schema.entries)
        .orderBy(desc(schema.entries.episode));
      const start = args.offset ?? 0;
      const page = args.limit ? rows.slice(start, start + args.limit) : rows.slice(start);
      return { entries: page.map(toOut) };
    },
  }),

  getimage: defineAction({
    description:
      "episode を指定して、その回の画像だけを返す（imageUrl）。画像が無い回では hasImage:false と imageUrl:null を返す。カードが表示領域に入ったときと詳細を開いたときに呼ぶ。",
    request: z.object({ episode: episodeField }),
    response: z.object({
      episode: z.number(),
      hasImage: z.boolean(),
      imageUrl: z.string().nullable(),
    }),
    async handler(ctx, args) {
      const row = await findEntry(ctx, args.episode);
      if (!row?.imageBlobKey) {
        return { episode: args.episode, hasImage: false, imageUrl: null };
      }
      const imageUrl = await ctx.blobs.getUrl(row.imageBlobKey).catch(() => null);
      return { episode: args.episode, hasImage: imageUrl !== null, imageUrl };
    },
  }),

  updateentry: defineAction({
    description:
      "誤りの訂正用。episode で対象を指定し、渡された項目だけを更新する（image に null を渡すと画像を外す）。対象が無ければ updated:false。通常の配信では使わない。",
    request: z.object({
      episode: episodeField,
      date: dateField.optional(),
      slot: slotField.optional(),
      idiom: requiredText(100).optional(),
      reading: requiredText(200).optional(),
      meaning: requiredText(2000).optional(),
      story: requiredText(20000).optional(),
      source: requiredText(5000).optional(),
      originalText: z.string().max(5000).optional(),
      sourceNote: z.string().max(5000).optional(),
      usage: z.string().max(5000).optional(),
      advice: requiredText(20000).optional(),
      question: z.string().max(5000).optional(),
      characterName: z.string().max(200).optional(),
      imageFileName: z.string().max(500).optional(),
      image: z.string().max(16000000).nullable().optional(),
      // 初版では保持のみ。受け付けても変更しない。
      favorite: z.boolean().optional(),
    }),
    response: z.object({
      ok: z.literal(true),
      episode: z.number(),
      updated: z.boolean(),
    }),
    async handler(ctx, args) {
      const row = await findEntry(ctx, args.episode);
      if (!row) {
        return { ok: true as const, episode: args.episode, updated: false };
      }
      const patch: Partial<EntryRow> = {};
      if (args.date !== undefined) patch.date = args.date;
      if (args.slot !== undefined) patch.slot = args.slot;
      if (args.idiom !== undefined) patch.idiom = args.idiom;
      if (args.reading !== undefined) patch.reading = args.reading;
      if (args.meaning !== undefined) patch.meaning = args.meaning;
      if (args.story !== undefined) patch.story = args.story;
      if (args.source !== undefined) patch.source = args.source;
      if (args.originalText !== undefined) patch.originalText = args.originalText;
      if (args.sourceNote !== undefined) patch.sourceNote = args.sourceNote;
      if (args.usage !== undefined) patch.usage = args.usage;
      if (args.advice !== undefined) patch.advice = args.advice;
      if (args.question !== undefined) patch.question = args.question;
      if (args.characterName !== undefined) patch.characterName = args.characterName;
      if (args.imageFileName !== undefined) patch.imageFileName = args.imageFileName;

      let replacedBlobKey: string | null = null;
      if (args.image !== undefined) {
        patch.imageBlobKey = args.image ? await storeImage(ctx, args.episode, args.image) : null;
        replacedBlobKey = row.imageBlobKey;
      }
      if (Object.keys(patch).length > 0) {
        await ctx
          .db<typeof schema>()
          .update(schema.entries)
          .set(patch)
          .where(eq(schema.entries.episode, args.episode));
        if (replacedBlobKey && replacedBlobKey !== patch.imageBlobKey) {
          await deleteBlobBestEffort(ctx, replacedBlobKey);
        }
        ctx.invalidateQueries();
      }
      return { ok: true as const, episode: args.episode, updated: true };
    },
  }),

  deleteentry: defineAction({
    description:
      "誤登録や検証用レコードの削除用。episode で対象を指定し、画像も一緒に消す。対象が無ければ deleted:false。通常の配信では使わない。",
    request: z.object({ episode: episodeField }),
    response: z.object({
      ok: z.literal(true),
      episode: z.number(),
      deleted: z.boolean(),
    }),
    async handler(ctx, args) {
      const row = await findEntry(ctx, args.episode);
      if (!row) {
        return { ok: true as const, episode: args.episode, deleted: false };
      }
      await ctx
        .db<typeof schema>()
        .delete(schema.entries)
        .where(eq(schema.entries.episode, args.episode));
      await deleteBlobBestEffort(ctx, row.imageBlobKey);
      ctx.invalidateQueries();
      return { ok: true as const, episode: args.episode, deleted: true };
    },
  }),
} satisfies ActionsModule;

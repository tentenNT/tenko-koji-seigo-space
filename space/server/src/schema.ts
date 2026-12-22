// Drizzle schema for 「天人の忠言」.
//
// 1回分を1レコードとし、回数（episode）を一意キー（主キー）にする。
// 項目は SPEC.md のデータモデルどおり。画像本体は ctx.blobs に置き、
// ここには blob キーだけを保持する。favorite は初版では保持のみで、
// 画面・アクションは後続実装（既定 false のまま）。

import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const entries = sqliteTable("entries", {
  episode: integer("episode").primaryKey(),
  date: text("date").notNull(),
  slot: text("slot", { enum: ["morning", "noon", "evening"] }).notNull(),
  idiom: text("idiom").notNull(),
  reading: text("reading").notNull(),
  meaning: text("meaning").notNull(),
  story: text("story").notNull(),
  source: text("source").notNull(),
  originalText: text("original_text").notNull().default(""),
  sourceNote: text("source_note").notNull().default(""),
  usage: text("usage").notNull().default(""),
  advice: text("advice").notNull(),
  question: text("question").notNull().default(""),
  characterName: text("character_name").notNull().default(""),
  imageFileName: text("image_file_name").notNull().default(""),
  imageBlobKey: text("image_blob_key"),
  favorite: integer("favorite").notNull().default(0),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

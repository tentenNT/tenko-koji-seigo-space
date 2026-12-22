# Data Plan

## Context provenance
- `SPEC.md を正本として初版（一覧と検索のみ）を作成し、space/seed-entries.json の過去回第1〜12回を初期データとして取り込んでください。新たな画像生成はしません。` (verbatim build request; SPEC.md in `~/workspace/github/tenko-koji-seigo-space-init/` is the source of truth for screens, data model, and the 5 actions)
- `初版は一覧と検索のみを実装し、お気に入りと思い出しクイズは後続のPRで追加する` (SPEC.md; favorite column is stored only, no UI/action for it)
- `登録漏れ・未完了処理・重複配信を許容してOutboxと自動復旧機構は作らない` (prior user decision recorded in memory; addentry idempotency via unique episode is the only duplicate guard)

## Tested sources
### Local seed file `~/workspace/github/tenko-koji-seigo-space-init/space/seed-entries.json`
**Used by**: initial migration seed rows (episodes 1-12), exactly as handed over
**Test command**: `python3 -c` load + per-entry field/length dump
**Sample output**: list of 12; episodes 1 塞翁失馬 (2026-12-19 morning) … 12 刎頸之交 (2026-12-22 evening); every entry has the 15 SPEC fields (episode/date/slot/idiom/reading/meaning/story/source/originalText/sourceNote/usage/advice/question/characterName/imageFileName); characterName and imageFileName empty for all 12; episode 3 has sourceNote (137 chars) and a Markdown link in source; originalText empty for all 12
**Processing**: rows inserted verbatim by the initial migration (favorite=0, image_blob_key NULL, created_at = delivery date + slot time JST). No text rewritten. Detail view renders Markdown-style `[text](https://…)` links in body fields as real links (balanced-paren URL scan, http/https only) and preserves paragraph breaks.

### SPEC.md (`~/workspace/github/tenko-koji-seigo-space-init/SPEC.md`)
**Used by**: whole design — 2 tabs （忠言一覧 / このスペースについて）, card fields, lazy getimage with client cache, client-side partial-match search over idiom/reading/source/characterName/meaning, chips すべて/画像あり only, data model, 5 actions (addentry/getstate/getimage/updateentry/deleteentry), acceptance criteria
**Test command**: full read of SPEC.md and space/README.md
**Sample output**: addentry idempotent returning `{ok, episode, created}`; image via `{"$file": "<パス>"}`; getstate returns all records without image body, hasImage only; getimage per episode; verification with episode 0 then deleteentry
**Processing**: implemented as specified. Two platform-idiomatic interpretations, intent preserved: (1) `image` request field is a base64 string, so `{"$file": path}` substitution delivers the file bytes without the agent outputting base64; MIME type is sniffed from magic bytes (JPEG/PNG/WebP/GIF) and bytes are owned in ctx.blobs with only the blob key in DB. (2) `getimage` returns `{episode, hasImage, imageUrl}` — the per-episode image served from blob storage — instead of inline base64 (~1MB per generated image), so lazy card loading stays light; getstate still carries no image body/URL. getstate accepts optional limit/offset (default: all) so pagination can be added later without breaking callers.

## Long-term data behavior
- **Refresh policy**: none. No external fetch, no schedule. New episodes arrive only when the delivery run calls addentry (same-run full-text registration per SPEC; cron wiring is a later step outside this build).
- **Growth**: 3 records/day, ~1,100/year. getstate returns text records only (no images), images lazy-loaded per visible card via IntersectionObserver and cached client-side by episode (promise cache, survives search filtering and detail round-trips).
- **Ordering**: episode descending (newest first) in getstate and list.
- **Time semantics**: `date` is the delivery date string (YYYY-MM-DD, Asia/Tokyo) and `slot` is morning/noon/evening; displayed as Japanese date with weekday computed from the date, plus 朝/昼/夕. `createdAt` is a server timestamp, returned as ISO, not displayed.

## Rejected approaches
- **Tried**: seeding via a 6th seed/import action + post_submit_action
  **Why rejected**: SPEC fixes the public actions at exactly 5; the 12 handed-over rows go in through the initial migration instead, so deleteentry is permanent and getstate stays a pure read.
- **Tried**: getimage returning base64 image body
  **Why rejected**: generated images are ~0.7–1.2MB; base64 in JSON per visible card is heavy on phone. Blob URL serves the same per-episode lazy contract.
- **Tried**: generating or sourcing images for episodes 1-12
  **Why rejected**: explicitly forbidden by the request; imageless cards render as text-only by design.

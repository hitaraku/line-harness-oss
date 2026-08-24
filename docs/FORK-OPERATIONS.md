# このフォークの運用

本家（`Shudesu/line-harness-oss`）に PR を出さず、**自分たちのフォークに独自機能を
持ったまま、本家のアップデートを定期的に取り込む**運用のための手順書。

上流の [FORK_CLOUDFLARE_WORKFLOW.md](FORK_CLOUDFLARE_WORKFLOW.md) が土台。
この文書はそこに書かれていない「独自機能を持つと何が起きるか」を補う。

## フォーク独自の変更

| 変更 | 内容 |
|------|------|
| 安全機構 | [SAFETY-GUARDRAILS.md](SAFETY-GUARDRAILS.md) — 監査ログ / 配信セーフガード / 承認 / RBAC / データ保持 |
| migration | `packages/db/migrations/900_safety_guardrails.sql` |

## リモート構成

```
origin    https://github.com/hitaraku/line-harness-oss.git   自分たちの本番
upstream  https://github.com/Shudesu/line-harness-oss.git    本家（fetch のみ）
```

`upstream` の push URL は無効値にしてある。本家に誤って push する事故を、
手元の設定で物理的に防ぐため。

```bash
git remote set-url --push upstream DISABLED_push_to_upstream_is_blocked
```

## 独自 migration の採番規則

**フォーク独自の migration は 900 番台から採る。**

本家は `0xx` 番台を使い続ける。次の空き番号（`071`）を取ると、本家が次に
`071_*.sql` を追加した瞬間にファイル名が衝突する。900 から始めれば本家に
約 830 番の余裕が残り、かつファイル名順で常に最後に適用される
（独自変更は本家の変更のあとに載るべきなので、これが正しい順序）。

新しい独自 migration は `901_`, `902_` と続ける。

## 取り込みで必ず衝突するもの

```
packages/db/bootstrap.sql
packages/db/bootstrap-meta.json
```

この 2 つは `schema.sql` + `migrations/*.sql` から**生成される**ファイル。
本家が migration を 1 つ追加すれば両方が書き換わり、こちらも独自 migration 分が
入っているため、ほぼ毎回テキスト衝突する。

**手でマージしてはいけない。** 生成 SQL を人力で継ぎ合わせると、スキーマが
それが写しているはずの migration 列とずれ、しかも動くので気づけない。
正しい解決は常に「両方捨てて再生成」で、その結果は
`packages/db/test/bootstrap.test.ts`（schema + 全 migration を実 SQLite に
流して突き合わせる）が検証する。

```bash
pnpm --dir packages/db generate:bootstrap
```

`scripts/sync-upstream.sh` と GitHub Actions はこれを自動でやる。

## 取り込み手順

### 自動（既定）

`Update from upstream` workflow が毎日 04:17 JST に走り、取り込み PR を作る。
手動実行は Actions タブから。

3 つの結果がある。

| 結果 | PR |
|------|-----|
| 衝突なし | 通常の PR |
| 生成ファイルのみ衝突 | 再生成済みの通常の PR |
| それ以外も衝突 | **draft** PR（衝突マーカー入り） |

3 番目は draft で、Worker CI も落ちる。誤ってマージされないようにするため。
このブランチ上で解決し、`./scripts/verify-fork.sh` を通してから ready にする。

> 上流版の workflow は衝突すると job が落ちるだけで PR が作られず、
> 「今日は上流に変更が無かったのか、衝突したのか」が区別できなかった。
> このフォークでは draft PR を必ず作るように変更してある。

### 手動

```bash
./scripts/sync-upstream.sh          # 同期用ブランチを切って取り込み
./scripts/sync-upstream.sh --on-current
```

生成ファイルだけの衝突なら自動で再生成して commit、それ以外が衝突したら
何を直すべきかを表示して止まる。最後に `verify-fork.sh` が走る。

## デプロイ前の検証

```bash
./scripts/verify-fork.sh
```

- typecheck: worker / db / sdk / mcp-server
- test: worker / db
- migration の additive-only ポリシー

**取り込み後は必ず通す。** 特に `bootstrap.test.ts` は、生成ファイルの解決を
間違えたときに落ちる唯一の砦になる。

## 本番反映

`main` にマージされると GitHub Actions が Cloudflare に deploy する。

新しい migration を含む取り込みでは、**deploy とは別に D1 への適用が必要**。

```bash
npx wrangler d1 execute <DB名> --remote --file=packages/db/migrations/<新しい migration>.sql
```

## 事故を防ぐルール

- `main` は本番 deploy ブランチとして扱う。直接 push しない
- 取り込みも独自機能も PR 経由
- `upstream` には push しない（push URL は無効化済み）
- 生成ファイルの衝突は再生成で解決する。手でマージしない
- 独自 migration は 900 番台

## ローカル初期セットアップ

新しい環境で clone した場合:

```bash
git clone https://github.com/hitaraku/line-harness-oss.git
cd line-harness-oss
git remote add upstream https://github.com/Shudesu/line-harness-oss.git
git remote set-url --push upstream DISABLED_push_to_upstream_is_blocked
pnpm install
# packages/db のテストにはネイティブビルドが要る
npm --prefix node_modules/.pnpm/better-sqlite3@*/node_modules/better-sqlite3 run build-release
```

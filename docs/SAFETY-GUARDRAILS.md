# Safety Guardrails

運用事故を防ぐための安全機構。**すべて環境変数によるオプトイン**で、
何も設定しなければ従来と完全に同じ挙動になる。個人利用では設定不要、
チーム運用や事業規模が大きくなった時点で必要なものだけ有効にする。

有効化は `wrangler secret put <NAME>` か `wrangler.toml` の `[vars]` で行う。

## 一覧

| 環境変数 | 例 | 効果 |
|---------|-----|------|
| `AUDIT_LOG_ENABLED` | `true` | 全書き込み操作を記録 |
| `DATA_RETENTION_DAYS` | `90` | 期限切れ監査ログを cron で自動削除 |
| `APPROVAL_THRESHOLD` | `100` | 閾値超えの配信に第三者の承認を要求 |
| `DAILY_BROADCAST_LIMIT` | `10` | 1 日の配信回数上限（超過で 429） |
| `REQUIRE_SEND_CONFIRMATION` | `true` | 送信に `confirmed: true` を要求 |
| `RBAC_ENABLED` | `true` | 権限単位のアクセス制御を有効化 |

適用には migration `900_safety_guardrails.sql` が必要。
テーブルを作るだけなので、適用しただけでは挙動は変わらない。

## 1. 監査ログ

`AUDIT_LOG_ENABLED=true`

POST / PUT / PATCH / DELETE をミドルウェアが自動検出し、スタッフ ID・操作・
対象リソース・IP・タイムスタンプを `audit_logs` に記録する。

設計上の 2 つの約束:

- **レスポンスをブロックしない。** 記録はレスポンス確定後に `waitUntil` で行い、
  書き込み失敗は握りつぶしてログ出力のみ。監査基盤の不調が配信業務を止めることはない。
- **リクエストボディは記録しない。** ボディにはチャネルシークレット・API キー・
  メッセージ本文が入る。記録するのは「誰が・何に対して・どうしたか」だけ。

LINE Webhook・LIFF・公開エンドポイント・認証エンドポイントは記録対象外
（機械的トラフィックで、運用者の意図を含まないため）。

```
GET /api/audit-logs?resourceType=broadcasts&staffId=...&action=POST&since=...
```

owner / admin のみ閲覧可。

## 2. 配信セーフガード

### ドライラン

```jsonc
POST /api/broadcasts/:id/send
{ "dryRun": true }
// → 200 { dryRun: true, data: { audienceCount: 1234, audienceCountExact: true } }
```

環境変数不要。常に利用できる。「何人に届くか」を答えることに危険はなく、
設定で塞ぐと「送ってみて確かめる」方向に運用者を追いやってしまうため。

`audienceCountExact: false` は事前に確定できない配信方式（multi-account-dedup）で、
この数字を確約として提示してはいけない。

### 確認ステップ

`REQUIRE_SEND_CONFIRMATION=true`

```jsonc
POST /api/broadcasts/:id/send
{}
// → 428 { error: "confirmation_required", data: { audienceCount: 1234 } }

POST /api/broadcasts/:id/send
{ "confirmed": true }
// → 送信
```

**これが AI に対する主要な防壁になる。** 判定はサーバー側なので、エージェントが
フラグを省略しても送信されない。MCP ツールは 428 を「対象者数を人間に提示して
指示を仰ぐ」という指示付きの構造化レスポンスとして返す。

### 緊急停止

```
POST /api/broadcasts/:id/stop
```

環境変数不要、全ロールが実行可。`stop_requested_at` を立て、バッチループが
各バッチの先頭でフラグを読む。

**保証されるのは「1 バッチ分の行き過ぎで止まる」ことであって、取り消しではない。**
LINE に渡し終えたバッチは回収できない。停止済みの配信はキューからも外れるので、
次の cron tick で再開されることはない。

停止は安全な方向の操作なので、権限で止めない。事故に気づいた人が
配信を始めた本人とは限らない。

### 日次配信上限

`DAILY_BROADCAST_LIMIT=10`

JST の当日に `sending` / `sent` になった配信数で判定し、超過で 429。
ドライランは対象外。

## 3. 承認ワークフロー

`APPROVAL_THRESHOLD=100`

`staff` ロールが閾値以上の配信を実行しようとすると、送信されずに
承認リクエストが作られる（同一配信につき pending は 1 件まで。
リトライしても増えない）。

```
POST /api/broadcast-approvals/:id/approve
POST /api/broadcast-approvals/:id/reject
```

- **自己承認は不可。** データ層で拒否するので、どの API 経路からも回避できない。
- 承認・却下は `AUDIT_LOG_ENABLED` の設定に関わらず監査ログに記録される。
  承認そのものが説明責任の記録だから。
- 対象者数を事前に確定できない配信は「閾値超え」として扱う。
  数えられないから素通しでは、この機構が防ごうとしている事故そのものになる。

## 4. RBAC

`RBAC_ENABLED=true`

3 ロール（owner / admin / staff）を基準に、スタッフ個人単位の付与・剥奪を重ねる。

| ロール | 既定の権限 |
|-------|-----------|
| owner | すべて |
| admin | 配信の読取・作成・送信・停止・承認、シナリオ、フォーム、友だち、監査ログ閲覧 |
| staff | 配信の読取・停止、友だちの読取 |

- **同一権限では剥奪が付与に優先する。** 権限を外すのは明示的な判断であり、
  古い付与レコードで覆されてはならない。
- `env-owner`（スタッフレコードを持たない環境 API キー）は常に通過する。
  セットアップ CLI が発行する非常用の identity で、上書き対象の行を持たない。
- 無効時はミドルウェアが素通しするため、既存のエンドポイントに適用しても
  オプトインするまで挙動は変わらない。

## 5. データ保持

`DATA_RETENTION_DAYS=90`

既存の cron トリガーで、期限を過ぎた `audit_logs` を削除する。
1 tick あたりの削除件数に上限があるため、大量に溜まった状態から始めても
Worker の実行時間を食い潰さない（複数 tick に分けて処理される）。

## 設計方針

「AI で何ができるか」だけでなく「AI が間違えたときにどう対処するか」を
設計に含める。具体的には次の 3 点を守っている。

1. **判定はサーバー側に置く。** クライアントや MCP ツールを信頼して
   ガードすると、フラグを省略するだけで回避できてしまう。
2. **安全な方向の操作は妨げない。** 停止とドライランに設定も権限も要求しない。
3. **失敗しても業務を止めない。** 監査ログの書き込み失敗が配信を落とすようでは、
   運用者は監査そのものを切ってしまう。

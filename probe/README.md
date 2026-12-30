# Cloudflare Workers 連線測試

從 Cloudflare Workers 用假車號 `TEST-0001` 對 21 個縣市 API 各試一次，列出哪些連得到。測完即可刪除。

```bash
npx wrangler@4 deploy -c probe/wrangler.jsonc
```

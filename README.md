# Avatar Enacted (`rblxapi_backend`)

Full-stack **Roblox 3D Avatar & Item Studio** featuring:
- **Repaired `rblxapi_backend` API server** (`Express`) with safe defaults, live polling, local `cdn/` cache fallback, and optional Roblox Open Cloud / `.ROBLOSECURITY` auth for live `-3d` endpoints.
- **100% Client-Side WebAssembly Rigging Engine** (`wasm/rblx_rigger.wasm`, compiled from `wasm/rblx_rigger.ts`) that normalizes/grounds Roblox meshes at `(0,0,0)` facing `+Z`, classifies shuffled `Player1..15` R15/R6 parts and `Handle*` accessories, places 16 anatomical joint pivots, solves vertex skin weights, and packs textures into a combined RGBA atlas with border gutter bleeding.
- **Three.js 3D Studio GUI & `.glb` Compiler** (`index.html`, `js/`) that combines `.obj`, `.mtl`, and PNG textures into a single embedded binary `.glb` rigged and ready for **Prisma3D**, complete with live pose testing (`Idle`, `Walk`, `Wave`, `Action`, manual bone sliders) and local `.obj` / `.zip` drag-and-drop.
- **One-Command GitHub Pages Deployment** (`./upload_github.sh`).

## Local Setup & Run

1. Install dependencies:
   ```bash
   npm install
   ```
2. Optional: copy `.env.example` to `.env` and fill in `ROBLOX_API_KEY` (Open Cloud `thumbnails:read`), `ROBLOX_OAUTH_TOKEN`, or `ROBLOX_COOKIE` (`.ROBLOSECURITY`) if you want live uncached Roblox 3D thumbnails:
   ```bash
   cp .env.example .env
   ```
3. Start the server:
   ```bash
   npm run dev
   ```
4. Open `http://localhost:3000/` in your browser.

## Deploy to GitHub Pages (`Avatar-enacted`)

Run the interactive upload script and enter your GitHub Personal Access Token (`repo` scope):
```bash
./upload_github.sh
```
The script creates the `Avatar-enacted` repository on your GitHub account, pushes all files to `main`, enables GitHub Pages from `/`, and triggers a Pages build.

## API Endpoints

- `GET /api/v1/health` — Server status & auth configuration check
- `GET /api/v1/samples` — Lists cached avatars & items in `cdn/`
- `GET /api/v1/user/detail?u=<username>` — Roblox user details + thumbnail
- `GET /api/v1/user/avatar?u=<username>` — Public avatar scales, `R6`/`R15` type, `bodyColors`, worn assets
- `GET /api/v1/user/obj3d?u=<username>` — JSON bundle (`objText`, `mtlText`, base64 textures)
- `GET /api/v1/user/download3D?u=<username>` — Download `.zip` of `.obj`, `.mtl`, and `.png` textures
- `GET /api/v1/item/detail?i=<assetId>` — Catalog item details
- `GET /api/v1/item/obj3d?i=<assetId>` — Catalog item 3D JSON bundle
- `GET /api/v1/item/download3D?i=<assetId>` — Download `.zip` of catalog item 3D assets
- `GET /api/v1/group/detail?g=<groupId>` — Roblox group details
- `GET /api/v1/game/detail?u=<universeId>` — Roblox universe/game details

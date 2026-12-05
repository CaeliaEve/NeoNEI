# NeoNEI

NeoNEI compiles exported Not Enough Items data into a read-only catalog of items, fluids, recipes, and icon atlases. The HTTP API supports localized names and Chinese and pinyin search.

NeoNEI 将 Not Enough Items 导出的物品、流体、配方和图标编译为只读目录。HTTP API 提供多语言名称，支持中文和拼音搜索。

## Quickstart / 快速开始

Use Go 1.27.4 or newer, as specified in `server/go.mod`. From the repository root, build the CLI, then compile, inspect, and serve a catalog:

请使用 `server/go.mod` 指定的 Go 1.27.4 或更新版本。在仓库根目录执行以下命令，构建 CLI，然后编译、检查并启动目录服务：

```sh
cd server
go build -o neonei ./cmd/neonei
cd ..

./server/neonei compile --dump ./dumps/data --out ./catalog
./server/neonei inspect --catalog ./catalog
./server/neonei serve --catalog ./catalog
```

On Windows, build with `go build -o neonei.exe ./cmd/neonei` and run `./server/neonei.exe`. The server defaults to `http://127.0.0.1:3002`; `/api/v1/health` shows the active `catalogId`. When `compile` publishes to the same catalog directory, `serve` checks for a new snapshot every `2s`. Set `--reload-interval 5s` to change the interval or `--reload-interval 0` to disable it. If a replacement cannot be opened and verified, the server keeps serving the current snapshot.

Windows 上请构建 `neonei.exe` 并运行 `./server/neonei.exe`。服务默认监听 `http://127.0.0.1:3002`，`/api/v1/health` 显示当前 `catalogId`。向同一目录发布新快照后，服务默认每 `2s` 检查一次并热切换。使用 `--reload-interval 5s` 可修改间隔，设为 `0` 可关闭热重载。新快照校验失败时会继续提供旧快照。

If you have a built frontend, open `http://127.0.0.1:3002/`. `serve` looks for `web/dist` under the working directory, then `../web/dist` relative to the executable. Use `--web-dir <dist-dir>` to point to a build containing `index.html`, or `--web-dir=none` (or `--web-dir=`) to disable web hosting.

如已构建前端，可打开 `http://127.0.0.1:3002/`。`serve` 先查找工作目录下的 `web/dist`，再查找相对于可执行文件的 `../web/dist`。可用 `--web-dir <dist-dir>` 指定包含 `index.html` 的构建目录，或用 `--web-dir=none`（也可用 `--web-dir=`）关闭网页托管。

Use repeatable `--locale` flags to add locale dump directories or individual `.jsonl.gz` files. `--icons` can point to an icon dump directory or an `icons.tar` file; it defaults to `icons.tar` in the main dump when present.

可重复使用 `--locale` 添加语言导出目录或单个 `.jsonl.gz` 文件。`--icons` 可指定图标导出目录或 `icons.tar` 文件；默认读取主导出目录中的 `icons.tar`（如有）。

GTNH exports can include `cropsnh_crops` (CropsNH crop and breeding data), `mobs_drops` (MobsInfo loot tables), and `gt_underground_fluids` (GregTech underground fluids by dimension). Filter recipes with `adapter=witchery` to find the oven, distillery, spinning wheel, kettle, and cauldron recipes.

GTNH 导出可包含 `cropsnh_crops`（作物与杂交）、`mobs_drops`（生物掉落）和 `gt_underground_fluids`（各维度地下流体）。配方可用 `adapter=witchery` 筛选。

## MCP bridge / MCP 桥接

From `server/`, build `go build -o neonei-mcp ./cmd/neonei-mcp` (`neonei-mcp.exe` on Windows). Configure your MCP client to launch that executable over stdio. The bridge connects to the running NeoNEI HTTP server; `--api` overrides the default `http://127.0.0.1:3002`, and `--timeout` overrides the default `30s`. To expose exporter status and job controls as well, pass `--exporter-dir` with the path to the game's `neonei-exporter` directory.

在 `server/` 中构建 `neonei-mcp`，并在 MCP 客户端中配置此可执行文件，以 stdio 方式运行。通过 `--api` 指定 NeoNEI 服务地址；通过 `--exporter-dir` 指定游戏的 `neonei-exporter` 目录，即可查询导出状态或提交导出任务。

See the [dump format / 导出格式](docs/dump-format.md) and [REST API reference / 接口参考](docs/api.md).

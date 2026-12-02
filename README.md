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

On Windows, build with `go build -o neonei.exe ./cmd/neonei` and run `./server/neonei.exe`. The server listens at `http://127.0.0.1:3002` by default; check `/api/v1/health` to confirm it is running. After compiling a new snapshot, restart `serve` to load it.

Windows 上请构建 `neonei.exe` 并运行 `./server/neonei.exe`。服务默认监听 `http://127.0.0.1:3002`，可用 `/api/v1/health` 检查状态。编译新快照后，重启 `serve` 即可加载。

Use repeatable `--locale` flags to add locale dump directories or individual `.jsonl.gz` files. `--icons` can point to an icon dump directory or an `icons.tar` file; it defaults to `icons.tar` in the main dump when present.

可重复使用 `--locale` 添加语言导出目录或单个 `.jsonl.gz` 文件。`--icons` 可指定图标导出目录或 `icons.tar` 文件；默认读取主导出目录中的 `icons.tar`（如有）。

See the [dump format / 导出格式](docs/dump-format.md) and [REST API reference / 接口参考](docs/api.md).

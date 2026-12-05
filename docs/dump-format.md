# Dumb Dump v1 协议规范

`Dumb Dump v1` 是 `NeoNEI-Exporter`（Java 导出模组）与 `NeoNEI/server`（Go 编译与后端服务）之间的唯一数据契约。

核心原则：
- Java 端只做顺序流式写入，不做排序、去重、拼音索引或图集拼接。
- Go 端离线完成校验、去重、多语言合并、拼音/FTS5 建库、图集打包与原子发布。

## 目录结构

```text
<dump-id>/
├── manifest.json               # 最后写入，作为导出完成的原子标记
├── items.jsonl.gz              # mode = data | all
├── fluids.jsonl.gz             # mode = data | all
├── ore_dict.jsonl.gz           # mode = data | all
├── groups.jsonl.gz             # mode = data | all
├── categories.jsonl.gz         # mode = data | all
├── recipes.jsonl.gz            # mode = data | all
├── domains/
│   ├── gt_materials.jsonl.gz   # P0
│   ├── gt_circuits.jsonl.gz    # P0
│   ├── gt_small_ores.jsonl.gz  # GregTech 小矿石
│   ├── tconstruct_materials.jsonl.gz # 匠魂工具材料
│   └── structures.jsonl.gz    # 多方块结构
├── locales/
│   └── <locale>.jsonl.gz       # mode = data | locale | all (如 en_US.jsonl.gz / zh_CN.jsonl.gz)
├── icons.tar                   # mode = icons | all (无压缩 USTAR，条目名为 <iconKey>.png)
├── animations.json             # 可选，图标及结构纹理的帧序列
├── block_textures.tar          # 可选，结构模型的纹理
└── diagnostics.jsonl           # 非致命告警与单条跳过记录
```

## 实体身份键（Entity Key）

- 物品：`registry + "@" + meta`（无 NBT）；有 NBT 时为 `registry + "@" + meta + "#" + sha256_hex_16(canonicalTypedNbt)`。
  - `registry` 保留原始 Forge 注册键（含大小写、空格、多重冒号）。
  - `meta` 保留原始 `int32`（支持 NotEnoughIDs `0..65535` 与通配符 `32767`）。
- 流体：`"fluid:" + registry`（无 NBT）；有 NBT 时追加 `"#" + sha256_hex_16(canonicalTypedNbt)`。
- 图标键 `iconKey`：仅含 `[a-z0-9_-]`，如 `"i_" + sha256_hex_16(itemKey)` 或 `"f_" + sha256_hex_16(fluidKey)`，对应 `icons.tar` 中 `<iconKey>.png`（64×64 RGBA PNG）。

## JSON 格式约定

### 1. `manifest.json`
```json
{
  "format": "neonei.dump",
  "version": 1,
  "dumpId": "20261202-193000-gtnh292-data",
  "mode": "data",
  "locale": "en_US",
  "createdAt": "2026-12-02T11:30:00Z",
  "exporterVersion": "0.1.0",
  "environment": {
    "mcVersion": "1.7.10",
    "javaVersion": "25.0.2",
    "modCount": 243,
    "worldName": "ExportWorld",
    "modsFingerprint": "abcdef..."
  },
  "counts": {
    "items": 1000,
    "fluids": 100,
    "oreGroups": 200,
    "groups": 20,
    "categories": 50,
    "recipes": 5000,
    "domains": 300,
    "locales": 1150,
    "icons": 0,
    "diagnostics": 0
  }
}
```
- `mode` 取值：`"data"` | `"icons"` | `"locale"` | `"all"`。

### 2. `items.jsonl.gz`
```json
{
  "key": "gregtech:gt.metaitem.01@11035",
  "registry": "gregtech:gt.metaitem.01",
  "meta": 11035,
  "nbt": null,
  "modId": "gregtech",
  "neiOrder": 1520,
  "groupKey": "gt.ingot",
  "stackLimit": 64,
  "durability": 0,
  "ores": ["ingotSteel"],
  "iconKey": "i_a1b2c3d4e5f60718"
}
```
- `nbt` 为 `null` 或 `TypedNbt` JSON 对象（`type`: `byte|short|int|long|float|double|byte_array|string|list|compound|int_array`）。
- `groupKey` 可为 `null` 或空字符串。
- `durability` 保留有符号 `int32`。
- `hidden`、`hasEffect` 均为可选布尔值，默认为 `false`。`hidden` 隐藏浏览、搜索及矿物词典中的条目，配方仍可引用；`hasEffect` 表示物品带有附魔光效。

### 3. `fluids.jsonl.gz`
```json
{
  "key": "fluid:molten.steel",
  "registry": "molten.steel",
  "nbt": null,
  "modId": "gregtech",
  "temperature": 1811,
  "isGas": false,
  "viscosity": 3000,
  "luminosity": 10,
  "density": 3000,
  "iconKey": "f_9876543210fedcba"
}
```
- `viscosity` 与 `density` 保留有符号 `int32`。

### 4. `ore_dict.jsonl.gz`
```json
{"ore": "ingotSteel", "members": ["gregtech:gt.metaitem.01@11035"]}
```

在 `GET /api/v1/items` 中，`ore` 默认是区分大小写的精确匹配；含 `*` 时忽略大小写，`*` 匹配任意字符序列，`%`、`_` 和 `\` 按字面匹配。`ore=*` 匹配所有具有矿辞条目的物品。`exclude` 可重复，也可用逗号或空白分隔；`q=steel -tiny -dust` 也可排除词项。只有词首的 `-` 紧跟字母、数字或中日韩字符时才表示排除，`anti-matter` 等含连字符的词仍为正向查询。排除词按子串匹配注册名或任意语言的纯文本名称、拼音和拼音首字母，不区分大小写；合计最多 8 个不同的词，每词最多 64 个 Unicode 字符。详见 [REST API v1](api.md)。

### 5. `groups.jsonl.gz`
```json
{"key": "gt.ingot", "order": 12, "representative": "gregtech:gt.metaitem.01@11035", "members": ["gregtech:gt.metaitem.01@11035"]}
```

### 6. `categories.jsonl.gz`
```json
{
  "id": "gt.recipe.assembler",
  "order": 15,
  "handler": "gregtech.nei.GTNEIDefaultHandler",
  "adapter": "gt5u",
  "iconKey": "i_a1b2c3d4e5f60718",
  "catalysts": ["gregtech:gt.blockmachines@211"]
}
```

### 7. `recipes.jsonl.gz`
```json
{
  "category": "gt.recipe.assembler",
  "order": 42,
  "adapter": "gt5u",
  "inputs": [
    {
      "slot": 0,
      "kind": "item",
      "choices": [
        {
          "key": "gregtech:gt.metaitem.01@11035",
          "amount": 2,
          "consume": "consume",
          "chance": 10000,
          "match": "exact",
          "returns": []
        }
      ]
    }
  ],
  "outputs": [
    {
      "slot": 0,
      "kind": "item",
      "key": "gregtech:gt.metaitem.01@17035",
      "amount": 1,
      "min": 1,
      "max": 1,
      "chance": 10000,
      "role": "result"
    }
  ],
  "grid": null,
  "durationTicks": 200,
  "euPerTick": 30,
  "voltageTier": "LV",
  "properties": { "circuit": 1, "cleanroom": true },
  "notes": ["Requires Cleanroom"]
}
```
- `kind`: `"item"` | `"fluid"`
- `consume`: `"consume"` | `"keep"` | `"damage"` | `"chance"`
- `match`: `"exact"` | `"wildcard_meta"` | `"ignore_nbt"` | `"ore"` | `"fluid"`
- `chance`: `0..10000` 万分比整数
- `returns`: 可选归还栈数组 `[{"kind": "item", "key": "...", "amount": 1}]`
- `grid`: 可为 `null`，或 `{"width": 3, "height": 3, "shaped": true, "cells": [0, null, 1, ...]}`
- `durationTicks`, `euPerTick`, `voltageTier` 均可为 `null`。
- 配方列表 API 支持精确 `voltageTier` 及包含端点的 `minVoltageTier`、`maxVoltageTier`。等级顺序为 `ULV, LV, MV, HV, EV, IV, LuV, ZPM, UV, UHV, UEV, UIV, UMV, UXV, MAX`，区分大小写。任一等级条件都会排除 `voltageTier: null` 的配方。
- `circuit` 查询参数精确匹配数值型 `properties.circuit`，取值 `0..255`。`special` 可为空，或为 `cleanroom`、`low_gravity`、`coil`、`fusion`、`fake`、`real`。`cleanroom` / `low_gravity` 接受相应布尔标志或 `properties.specialValue` 为 `-200` / `-100`；`coil` / `fusion` 要求 `properties.coil_heat` / `properties.fusion_threshold` 大于零；`fake` 匹配 `properties.fake` 为 `true` 或 `1`，`real` 匹配缺省、空值、`false` 或 `0`。这些条件同时用于物品和分类配方列表。

### 8. `locales/<locale>.jsonl.gz`
```json
{"kind": "item", "key": "gregtech:gt.metaitem.01@11035", "name": "钢锭", "tooltip": ["Fe", "§7熔点: 1811 K"]}
{"kind": "domain", "key": "structures:1000", "name": "电力高炉", "tooltip": ["需要线圈"]}
```
- `kind`: `"item"` | `"fluid"` | `"category"` | `"domain"`。
- `kind: "domain"` 的 `key` 必须是 `<domain>:<id>`，与领域记录的 `domain` 和 `id` 精确匹配。`id` 本身可包含冒号。`tooltip` 为字符串数组，例如结构说明、化学式或突变条件；没有内容时为 `[]`。
- `data` 和 `all` 导出在写入领域记录时同时写入当前语言的本地化行。`locale` 导出仅写本地化行，可与已有数据导出合并。旧导出缺少领域本地化行时仍可编译，显示原始领域名称。

### 9. `domains/<domain>.jsonl.gz`
```json
{
  "domain": "gt_materials",
  "id": "Steel",
  "name": "Steel",
  "searchText": "Steel 钢 Fe",
  "linkedItems": ["gregtech:gt.metaitem.01@11035"],
  "data": {}
}
```

- `gt_small_ores` 记录 GregTech 小矿石，`tconstruct_materials` 记录匠魂工具材料。它们沿用上述记录格式，通过 `linkedItems` 关联物品，并使用 `gt_small_ores:<id>`、`tconstruct_materials:<id>` 作为 `en_US` / `zh_CN` 等语言的本地化键。编译后可按名称、拼音或首字母搜索，也可从物品详情的 `domains[]` 查找关联记录。
- `structures` 的 `id` 可以是 GT ID，也可以是 `sl:some.mod.TileClass` 一类的 StructureLib ID。`data` 的可选顶层字段包括 `controllerFacing`（控制器朝向）、`maxTier`（最高等级）、`channels`（`[{"name": "coil", "min": 0, "max": 3}]`）和 `variants`。
- `variants` 中每项包含 `tier`、`dimensions`、`totalBlocks`、`controllerPos`、`blockCounts` 和 `voxels`。变体与基础布局共用顶层 `palette` 和 `models`；`voxels` 按 `[x, y, z, paletteIndex]` 四元组存储扁平数组，`models[paletteIndex]` 为对应的方块模型。
- 编译时保留结构数据，只转换顶层 `models[*][*].t` 纹理键：能在图集中解析时替换为 `a: [atlas, x, y]`，无法解析时去掉 `t` 且不提供 `a`。动画完整时另写 `af: [[x, y], ...]`（同一图集）和 `at: [毫秒, ...]`。

### 10. `diagnostics.jsonl`
```json
{"stage": "recipes", "severity": "warn", "handler": "...", "index": 0, "code": "...", "message": "..."}
```

### 11. `animations.json`（可选）
```json
{"i_a1b2c3d4e5f60718":{"frames":["i_a1b2c3d4e5f60718","i_a1b2c3d4e5f60718_f01"],"frameTimesMs":[50,100]}}
```
- 键是基础图标或纹理键；`frames` 按播放顺序列出 `icons.tar` 或 `block_textures.tar` 内不含 `.png` 后缀的帧键，可重复。至少两帧，每帧对应一个正整数毫秒时长。最多 64 个不同帧键（含基础键）成组打包到同一张图集；缺帧时只使用基础图。没有此文件的 v1 导出仍可编译。

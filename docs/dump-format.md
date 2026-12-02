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
│   └── gt_circuits.jsonl.gz    # P0
├── locales/
│   └── <locale>.jsonl.gz       # mode = data | locale | all (如 en_US.jsonl.gz / zh_CN.jsonl.gz)
├── icons.tar                   # mode = icons | all (无压缩 USTAR，条目名为 <iconKey>.png)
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
- `durationTicks`, `euPerTick`, `voltageTier` 均可为 `null`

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

### 10. `diagnostics.jsonl`
```json
{"stage": "recipes", "severity": "warn", "handler": "...", "index": 0, "code": "...", "message": "..."}
```

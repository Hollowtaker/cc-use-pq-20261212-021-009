# 分级卷与冷柜交接
收货员从本地档案中查看鲜切花批号、拍卖要求、冷柜交接单和实际分级。档案容纳独立纯文本及压缩格，完整目录提供每格确切范围和内容校验。损坏的格不会算入库存。两端独立签认、数量相同且原冷柜在场余量足够时才能办理转移。新柜的分级依据必须与实际进柜后的材料相符。

在预装环境中用 `npm test` 检查业务和用 `npm run acceptance` 完整办理。输入清单每项为 `catalog` 和 `path`，文件只使用示例里的本地合成数据，时间以工作台逻辑分钟计算。

```sh
npm run build
node dist/src/main.js catalog manifest.json 40 20
node dist/src/main.js lot manifest.json LOT-A 40
node dist/src/main.js issue manifest.json LOT-A CHILL 40 8192 hands.json
node dist/src/main.js receipt hands.json
node dist/src/main.js audit manifest.json hands.json
```

收发凭据的预算覆盖实际压缩来源及独立验回需要的展开字节，均必须在上限内。回读独立凭据可核对当时实际放行量，查验现有档案还能否提供相同证据须走另一次复核。

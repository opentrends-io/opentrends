# OpenTrends 网页行为统计

GA4 沿用已有事件名和事件维度 `choice`、`link_area`、`percent_scrolled`。网页由一个客户端组件处理页面切换、滚动和点击。外部站点仍可使用原有的 `/dc-analytics.js`；OpenTrends 自己的 HTML 不再引入它。

| 要回答的问题 | 事件与口径 |
| --- | --- |
| 哪些登录真正完成？ | `sign_in_start` 是选择 Google 或 GitHub。仅当同一标签页在 10 分钟内发起该方式的登录、回到对应回调、并读到站内登录会话时，计一次 `login`。读取后即消费这次尝试。`login_failed` 记录发起请求明确失败，`logout` 记录退出请求成功。关闭外部授权页只留下 start。 |
| 分享图片成功了吗？ | `share_summary` 的 copy、download 是操作意图。`share_result` 的 image_copied、failed 取自剪贴板 Promise 的结果。下载只沿用原有的 download 点击数，浏览器无法确认落盘。两个阶段分开看，避免相加。 |
| 搜索有没有找到内容？ | 快捷键和按钮共用 `open_search`；停输 800ms 且来源查询成功后，`search_completed` 记录 zero、1_5、6_20 或 21_plus。`open_search_result` 记录 source 或 headline，支持鼠标和回车。 |
| 摘要有无成功交付？ | `summary_result` 按主题、语言、时间窗口和状态去重。ready 是已有可读摘要，empty 是空结果，pending 是等待生成，stale 是刷新失败但仍显示旧摘要，failed 是失败且无可读摘要。重试按钮产生 `summary_retry`，后台轮询不会产生手动重试事件。 |
| 从哪里进入阅读？ | 首页保留已有 CTA 名称，其余内链补 `landing_click` 和 `navigation_click`。外链继续使用 `click`，来源、流式、事件、引用用 `link_area` 区分。已标注的操作优先，一个点击只交给一个处理器。 |
| 如何使用来源和排版？ | 来源管理和卡片沿用 follow、pin、hide 等现有事件；补充显示、折叠、完成排序和视图入口。`change_layout` 在新排版写入本地后计数，点击当前排版不会新增一次。 |

## 隐私和开关

- 浏览器首次加载 GA4、Ahrefs 前检查 DNT、GPC 和已有拒绝记录。存储不可读或记录格式无效时关闭两项统计。自行发送的事件会再次检查。已经发出的第三方请求无法撤回。
- 不新增同意弹窗，不写入同意记录。动态页面按路由模板上报，搜索文本、文章标题、账户资料、错误详情及外链路径均不进入产品事件。既有公开营销参数保留格式及长度限制。
- `VITE_PRODUCT_ANALYTICS_ENABLED=false` 关闭行为事件，独立配置的网站流量统计保留。未配置对应服务时，不加载其脚本。
- Preview 默认静默。在当前标签打开 `?analytics_debug=1`，可通过控制台 `window.otAnalyticsDebug.events` 查看最近 200 条；刷新清空事件。同一标签继续调试，无第三方统计请求。
- 连续相同动作 750ms 内合并，每分钟至多 60 个事件，每份文档至多 400 个；GA 命令队列同样有 400 条上限。超过上限丢弃，不重试。
- 正式发布前确认 GA4 数据流未额外启用自动 SPA pageview、滚动、外链、站内搜索等重复采集。Preview 回执证明网页触发和去重；正式入库要在生产发布后另验。

# 🦖 DINO RACE · 恐龙跑酷挑战赛

断网小恐龙（Chrome Dino）复刻版网页游戏，专为比赛设计：

- 玩家输入 **昵称 + 密码** 进入赛场（首次自动注册，之后凭密码登录，防止别人冒用你的昵称刷分）
- 玩法与原版一致：空格/↑ 跳跃、↓ 下蹲、仙人掌 + 翼龙、越跑越快、每 100 分提示音、700 分进入黑夜模式
- 每局结束自动上传成绩，**每人只保留最高分**，实时排行榜自动排名（前三名有奖牌）
- 手机可玩：点按画面上方跳跃，按住下方下蹲
- 基础防作弊：密码 SHA-256 加盐存储、登录令牌 7 天有效、每局服务端计时校验分数增速

## 项目结构

```
dino-race/
├── public/
│   └── index.html     # 游戏本体（单文件，双击也能本地玩）
├── worker.js          # Cloudflare Worker 后端（登录 / 成绩 / 排行榜 API）
├── wrangler.toml      # Cloudflare 部署配置
├── package.json
└── README.md
```

---

## 部署到 Cloudflare Workers（推荐，免费）

> 你需要：一个 Cloudflare 账号（https://dash.cloudflare.com 注册，免费）。
> 全程不需要服务器，Workers 免费额度足够一个班级/年级的比赛使用。

### 第 1 步：把代码传到 GitHub

1. 在 GitHub 新建一个仓库，例如 `dino-race`（Public/Private 均可）。
2. 把本文件夹里的所有文件上传到仓库根目录（网页端 Add file → Upload files 直接拖进去即可）。
   - 注意保持目录结构：`public/index.html` 必须在 `public` 文件夹里。
   - 如果用命令行：
     ```bash
     git init && git add . && git commit -m "dino race"
     git remote add origin https://github.com/你的用户名/dino-race.git
     git push -u origin main
     ```

### 第 2 步：创建 KV 数据库（存排行榜）

1. 打开 Cloudflare 控制台 → 左侧 **Storage & Databases → KV**。
2. 点 **Create namespace**，名字填 `DINO_RACE_DB`，创建。
3. 在列表里复制这个 namespace 的 **ID**（一串 32 位字符）。
4. 打开仓库里的 `wrangler.toml`，把
   ```toml
   id = "在这里填入你的KV命名空间ID"
   ```
   换成你复制的 ID，提交保存。

### 第 3 步：连接 GitHub 自动部署（Workers Builds）

1. Cloudflare 控制台 → **Workers & Pages → Create → Workers → Import a repository**（连接你的 GitHub 账号并授权访问 `dino-race` 仓库）。
2. 选择 `dino-race` 仓库，构建配置保持默认即可：
   - Build command：留空（本项目无需构建）
   - Deploy command：`npx wrangler deploy`
3. 点 **Save and Deploy**，等待部署完成（通常 1 分钟内）。
4. 完成后会得到一个网址，形如：
   ```
   https://dino-race.你的子域.workers.dev
   ```
   把这个网址发给参赛同学，输入昵称密码就能玩，成绩全球同榜。

以后每次 `git push`，Cloudflare 都会自动重新部署。

### 替代方式：本地命令行部署（不用 GitHub 也行）

```bash
# 在项目根目录
npm install                      # 安装 wrangler
npx wrangler login               # 浏览器里授权 Cloudflare 账号
npx wrangler kv namespace create DINO_RACE_DB
# ↑ 命令会输出一个 id，把它填进 wrangler.toml 的 kv_namespaces.id
npx wrangler deploy              # 部署，输出 workers.dev 网址
```

本地调试：`npm run dev` 后访问 http://localhost:8787 （本地模拟 KV，数据与线上独立）。

---

## 可选：同时放到 GitHub Pages

`public/index.html` 是单文件游戏，可以直接开 GitHub Pages 托管。但注意：

- **不改任何东西**：页面探测不到后端时自动进入「本地模式」，排行榜只存在玩家自己浏览器里，适合单机练习。
- **想要联网排行榜**：把 `index.html` 顶部的
  ```js
  const API_BASE = '';
  ```
  改成你的 Worker 地址，例如
  ```js
  const API_BASE = 'https://dino-race.你的子域.workers.dev';
  ```
  后端已开放 CORS，GitHub Pages 页面可以直接调用 Worker 的排行榜。

---

## 比赛管理小贴士

- **改比赛名称/文案**：编辑 `public/index.html` 里的标题、`login-sub` 副标题即可。
- **清空排行榜重开一届**：Cloudflare 控制台 → KV → `DINO_RACE_DB` → 删除 `u:` 开头的 key（或整个 namespace 重建后更新 id）。
- **查看原始数据**：KV 里 `u:昵称` 是每位玩家的最佳成绩，`t:` 是登录令牌（7 天自动过期），`r:` 是对局凭证（1 小时自动过期）。
- **绑定自己的域名**：Worker → Settings → Domains & Routes → Add Custom Domain。

## 已知边界（诚实说明）

- KV 是最终一致性存储：排行榜刷新可能有 **最长约 60 秒** 的延迟，比赛场景完全够用。
- Workers/KV 免费额度：每天 10 万次请求、KV 1000 次写入。每局游戏约产生 2~3 次写入，**每天约 300 局以内免费**；规模更大可升级 5 美元/月的 Workers Paid（KV 写入 100 万次/天）。
- 防作弊是「校验分数增速 + 密码保护昵称」级别，能挡住改 localStorage、直接调接口刷分；但挡不住高水平玩家写自动跳跃脚本。重要比赛建议配合线下监督。
- 密码使用 SHA-256 加盐哈希存储，不存明文；但这是校园比赛级方案，请勿复用重要账号的密码。
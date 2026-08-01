# Build arguments for image source selection
# 使用 Docker Hub 官方镜像（如果网络有问题，请配置 Docker 镜像加速器）
# 或者使用以下国内镜像源：
# 网易镜像: hub-mirror.c.163.com/library/node:20-alpine
# 腾讯云: ccr.ccs.tencentyun.com/library/node:20-alpine
ARG NODE_IMAGE=node:20-alpine
ARG NGINX_IMAGE=nginx:alpine

# Build Stage
FROM ${NODE_IMAGE} AS builder

WORKDIR /app

# Configure npm registry for faster installation in China
RUN npm config set registry https://registry.npmmirror.com

# Copy package files
COPY package*.json ./

# Install dependencies (skip postinstall to avoid needing entrypoints at this stage)
RUN npm install --ignore-scripts

# Copy source code
COPY . .

# Run wxt prepare manually after source code is copied
RUN npm run postinstall

# Build the extension
RUN npm run build

# Create zip file for distribution
RUN npm run zip

# Serve Stage
FROM ${NGINX_IMAGE}

# Remove default nginx config and copy our custom config
RUN rm -f /etc/nginx/conf.d/default.conf
COPY nginx.conf /etc/nginx/conf.d/default.conf

# Copy built artifacts to nginx serve directory
# We copy the zip file for easy download and the unpacked folder for reference
COPY --from=builder /app/.output/*.zip /usr/share/nginx/html/extension.zip
COPY --from=builder /app/.output/chrome-mv3 /usr/share/nginx/html/unpacked

# Set proper permissions for nginx to access files
RUN chmod -R 755 /usr/share/nginx/html && \
    find /usr/share/nginx/html -type d -exec chmod 755 {} \; && \
    find /usr/share/nginx/html -type f -exec chmod 644 {} \;

# Create simple index page
RUN echo '<!DOCTYPE html><html><head><meta charset="UTF-8"><title>Chrome 扩展构建产物</title><style>body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Arial,sans-serif;max-width:800px;margin:50px auto;padding:20px;background:#f5f7fa}h1{color:#333;margin-bottom:30px;border-bottom:2px solid #e0e0e0;padding-bottom:10px}.card{background:white;border-radius:12px;padding:30px;margin-bottom:20px;box-shadow:0 4px 12px rgba(0,0,0,0.1)}h2{color:#495057;margin-bottom:20px;font-size:20px}ul{list-style:none;padding:0;display:flex;gap:15px;flex-wrap:wrap}li{margin:0}a{display:inline-block;padding:12px 24px;background:#2196F3;color:white;text-decoration:none;border-radius:8px;transition:all 0.3s}a:hover{transform:translateY(-2px);box-shadow:0 6px 20px rgba(33,150,243,0.4);background:#1976D2}.steps{list-style:decimal;padding-left:20px;display:block}.steps li{margin:10px 0;color:#666;line-height:1.6;list-style:decimal}p{color:#666;line-height:1.6;margin:10px 0}.test-element{margin:20px 0;padding:15px;background:#f9f9f9;border-radius:6px;text-align:center}button{background:#4CAF50;color:white;border:none;padding:12px 24px;border-radius:6px;font-size:16px;cursor:pointer;transition:all 0.3s}button:hover{background:#45a049;transform:translateY(-2px);box-shadow:0 4px 12px rgba(76,175,80,0.3)}</style></head><body><h1>🚀 Chrome 扩展构建产物</h1><div class="card"><h2>📦 下载扩展</h2><ul><li><a href="extension.zip">下载扩展 (.zip)</a></li><li><a href="unpacked/">查看解压文件</a></li></ul></div><div class="card"><h2>✅ 验证步骤</h2><ol class="steps"><li>在 Chrome 中打开 <code>chrome://extensions/</code>，开启"开发者模式"</li><li>点击"加载已解压的扩展程序"，选择 <code>unpacked</code> 目录</li><li>访问包含"查看3024结果"文字的网页，扩展会自动检测并高亮显示</li><li>点击扩展图标查看状态：显示"已点击3024"表示检测成功</li></ol><div class="test-element"><p style="margin-bottom:15px;color:#666">测试元素（扩展程序应自动检测并高亮）：</p><button>查看3024结果</button></div></div></body></html>' > /usr/share/nginx/html/index.html

EXPOSE 80

CMD ["nginx", "-g", "daemon off;"]

import { defineConfig } from 'vitepress'

export default defineConfig({
  title: 'Deploy CLI',
  description: '部署 CLI：Docker/nginx/项目部署的终端 TUI 与 CLI',
  // 文档站挂回 portal 路径 pyflow.icu/deploy-cli/（继承 portal 证书，HTTPS 直接可用），base 与路径一致
  base: '/deploy-cli/',
  // docs/superpowers/ 为工作过程文档，不进文档站
  srcExclude: ['superpowers/**'],
  themeConfig: {
    nav: [
      { text: '指南', link: '/guide/' },
      { text: '配置', link: '/guide/config' },
      { text: 'GitHub', link: 'https://github.com/nan1010082085/deploy-cli' }
    ],
    sidebar: [
      {
        text: '指南',
        items: [
          { text: '快速开始', link: '/guide/' },
          { text: '配置说明', link: '/guide/config' },
          { text: '部署', link: '/guide/deploy' },
          { text: 'SSH 隧道', link: '/guide/tunnels' },
          { text: '快捷键', link: '/guide/shortcuts' },
        ]
      }
    ],
    socialLinks: [
      { icon: 'github', link: 'https://github.com/nan1010082085/deploy-cli' }
    ]
  }
})

import { defineConfig } from 'vitepress'

export default defineConfig({
  title: 'Deploy CLI',
  description: '本地 TUI 工具 - SSH 隧道 & 部署脚本管理',
  base: '/deploy-cli/',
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
          { text: 'SSH 隧道', link: '/guide/tunnels' },
          { text: '部署脚本', link: '/guide/deploy' },
          { text: '快捷键', link: '/guide/shortcuts' },
        ]
      }
    ],
    socialLinks: [
      { icon: 'github', link: 'https://github.com/nan1010082085/deploy-cli' }
    ]
  }
})

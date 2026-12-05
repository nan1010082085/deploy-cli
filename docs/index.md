---
layout: home

hero:
  name: Deploy CLI
  text: Docker · nginx · 项目部署
  tagline: 部署 CLI：终端 TUI 与 CLI
  actions:
    - theme: brand
      text: 快速开始
      link: /guide/
    - theme: alt
      text: GitHub
      link: https://github.com/nan1010082085/deploy-cli

features:
  - icon: 🚀
    title: 声明式部署流水线
    details: deploy.yaml 声明项目，update → pre → build → up → nginx → health → post 一条命令跑完，失败即停
  - icon: 🌐
    title: nginx 站点托管
    details: 自动生成 deploy-cli-<slug>.conf 并启用，nginx -t 失败自动回滚，acme.sh/certbot 签发 HTTPS
  - icon: 🖥️
    title: 六面板 TUI
    details: Projects/Containers/Deploy/Status/Tunnels/Output，创建向导一键建托管项目，破坏性操作确认闸
  - icon: 🔌
    title: SSH 隧道
    details: 本地端口转发，Chat2DB/DBeaver 等工具直连 localhost，autoStart 自动连接，退出自动清理

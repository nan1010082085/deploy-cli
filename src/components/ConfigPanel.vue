<script setup lang="ts">
import { ref } from 'vue';
import { Box, Text, useInput } from '@vue-tui/runtime';
import InputModal from './InputModal.vue';
import type { AppConfig, ServerConfig, TunnelConfig, ProjectConfig } from '../types';

const props = defineProps<{
  config: AppConfig;
  isActive: boolean;
  visible: boolean;
}>();

const emit = defineEmits<{
  configChanged: [];
}>();

type ModalType = 'server' | 'tunnel' | 'project' | null;
const modalType = ref<ModalType>(null);

useInput((event) => {
  if (!props.visible || modalType.value !== null) return;
  // R16 热修：可打印字符以 type:'text' 到达（@vue-tui 0.3.0），归一为字符键名走原分发
  const name = event.type === 'text' ? (event.text.length === 1 ? event.text : undefined) : event.type === 'key' ? event.key.name : undefined;
  if (name === undefined) return;
  if (name === '1') modalType.value = 'server';
  else if (name === '2') modalType.value = 'tunnel';
  else if (name === '3') modalType.value = 'project';
  else if (name === 'escape') {
    emit('configChanged');
  }
});

function handleSubmit(values: Record<string, string>) {
  const type = modalType.value;
  modalType.value = null;

  if (type === 'server') {
    const server: ServerConfig = {
      name: values.name,
      host: values.host,
      port: parseInt(values.port) || 22,
      username: values.username || 'root',
      privateKey: values.privateKey || undefined,
      password: values.password || undefined,
    };
    props.config.servers.push(server);
  } else if (type === 'tunnel') {
    const tunnel: TunnelConfig = {
      name: values.name,
      server: values.server,
      localPort: parseInt(values.localPort) || 3306,
      remoteHost: values.remoteHost || '127.0.0.1',
      remotePort: parseInt(values.remotePort) || 3306,
      autoStart: values.autoStart === 'y' || values.autoStart === 'true',
    };
    props.config.tunnels.push(tunnel);
  } else if (type === 'project') {
    const project: ProjectConfig = {
      name: values.name,
      path: values.path,
      deployDir: values.deployDir || 'deploy',
      server: values.server || undefined,
    };
    props.config.projects.push(project);
  }

  emit('configChanged');
}

function handleCancel() {
  modalType.value = null;
}

const serverFields = [
  { key: 'name', label: '名称     ', placeholder: 'prod-web' },
  { key: 'host', label: '主机     ', placeholder: 'example.com' },
  { key: 'port', label: '端口     ', default: '22' },
  { key: 'username', label: '用户     ', default: 'root' },
  { key: 'privateKey', label: '私钥路径 ', placeholder: '~/.ssh/id_rsa' },
];

const tunnelFields = [
  { key: 'name', label: '名称       ', placeholder: 'MySQL' },
  { key: 'server', label: '服务器名   ', placeholder: 'prod-web' },
  { key: 'localPort', label: '本地端口   ', placeholder: '3306' },
  { key: 'remoteHost', label: '远程主机   ', default: '127.0.0.1' },
  { key: 'remotePort', label: '远程端口   ', placeholder: '3306' },
  { key: 'autoStart', label: '自动启动   ', default: 'n' },
];

const projectFields = [
  { key: 'name', label: '项目名   ', placeholder: 'my-app' },
  { key: 'path', label: '本地路径 ', placeholder: '~/work/my-app' },
  { key: 'deployDir', label: '脚本目录 ', default: 'deploy' },
  { key: 'server', label: '服务器名 ', placeholder: 'prod-web' },
];
</script>

<template>
  <!-- 配置面板 -->
  <Box
    v-if="visible && modalType === null"
    :flexDirection="'column'"
    :borderStyle="'round'"
    :borderColor="'yellow'"
    :padding="1"
    :width="50"
    :position="'absolute'"
    :top="3"
    :left="3"
  >
    <Text bold color="yellow">配置管理</Text>
    <Box :flexDirection="'column'" :marginTop="1" :gap="1">
      <Text color="cyan">[1] 添加服务器</Text>
      <Text color="cyan">[2] 添加隧道</Text>
      <Text color="cyan">[3] 添加项目</Text>
    </Box>
    <Box :flexDirection="'column'" :marginTop="1">
      <Text dimColor>当前: {{ config.servers.length }} 服务器, {{ config.tunnels.length }} 隧道, {{ config.projects.length }} 项目</Text>
    </Box>
    <Box :flexDirection="'row'" :marginTop="1">
      <Text dimColor>[Esc] 保存并关闭</Text>
    </Box>
  </Box>

  <!-- 添加服务器弹窗 -->
  <InputModal
    :title="'添加服务器'"
    :fields="serverFields"
    :visible="modalType === 'server'"
    @submit="handleSubmit"
    @cancel="handleCancel"
  />

  <!-- 添加隧道弹窗 -->
  <InputModal
    :title="'添加隧道'"
    :fields="tunnelFields"
    :visible="modalType === 'tunnel'"
    @submit="handleSubmit"
    @cancel="handleCancel"
  />

  <!-- 添加项目弹窗 -->
  <InputModal
    :title="'添加项目'"
    :fields="projectFields"
    :visible="modalType === 'project'"
    @submit="handleSubmit"
    @cancel="handleCancel"
  />
</template>

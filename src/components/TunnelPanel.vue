<script setup lang="ts">
import { ref, watch } from 'vue';
import { Box, Text, useInput } from '@vue-tui/runtime';
import type { TunnelState } from '../types';

const props = defineProps<{
  tunnels: TunnelState[];
  isActive: boolean;
}>();

const emit = defineEmits<{
  start: [name: string];
  stop: [name: string];
  startAll: [];
}>();

const selected = ref(0);

watch(() => props.tunnels.length, (len) => {
  if (selected.value >= len) selected.value = Math.max(0, len - 1);
});

useInput((event) => {
  if (!props.isActive) return;
  // R16 热修：可打印字符以 type:'text' 到达（@vue-tui 0.3.0），归一为字符键名走原分发
  const name = event.type === 'text' ? (event.text.length === 1 ? event.text : undefined) : event.type === 'key' ? event.key.name : undefined;
  if (name === undefined) return;
  if (name === 'j' || name === 'down') {
    selected.value = Math.min(selected.value + 1, props.tunnels.length - 1);
  } else if (name === 'k' || name === 'up') {
    selected.value = Math.max(selected.value - 1, 0);
  } else if (name === 's') {
    const t = props.tunnels[selected.value];
    if (t) emit('start', t.name);
  } else if (name === 'x') {
    const t = props.tunnels[selected.value];
    if (t) emit('stop', t.name);
  } else if (name === 'a') {
    emit('startAll');
  }
}, { isActive: () => props.isActive });
</script>

<template>
  <Box
    :flexDirection="'column'"
    :borderStyle="'single'"
    :borderColor="isActive ? 'cyan' : 'gray'"
    :padding="1"
    :flexGrow="1"
    :flexShrink="0"
  >
    <Text bold color="cyan">Tunnels</Text>
    <Box v-if="tunnels.length === 0" :flexDirection="'column'">
      <Text dimColor>暂无隧道配置</Text>
      <Text dimColor>编辑 ~/.deploy-cli/config.json 添加</Text>
    </Box>
    <Box v-else :flexDirection="'column'" :marginTop="1">
      <Box
        v-for="(t, i) in tunnels"
        :key="t.name"
        :flexDirection="'row'"
        :gap="1"
        :flexShrink="0"
      >
        <Text :color="t.status === 'running' ? 'green' : t.status === 'error' ? 'red' : 'gray'">
          {{ t.status === 'running' ? '●' : t.status === 'error' ? '✗' : '○' }}
        </Text>
        <Text :bold="i === selected" :color="i === selected ? 'cyan' : 'default'">
          {{ t.name }}
        </Text>
        <Text dimColor>:{{ t.localPort }} -> {{ t.remoteHost }}:{{ t.remotePort }}</Text>
        <Text v-if="t.autoStart" dimColor>(auto)</Text>
      </Box>
    </Box>
    <Box :flexDirection="'row'" :marginTop="1" :gap="2" :flexShrink="0">
      <Text dimColor>[s]tart [x]stop [a]ll</Text>
    </Box>
  </Box>
</template>

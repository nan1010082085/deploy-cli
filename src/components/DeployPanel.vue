<script setup lang="ts">
import { ref, watch } from 'vue';
import { Box, Text, useInput } from '@vue-tui/runtime';
import type { DeployScript } from '../types';

const props = defineProps<{
  scripts: DeployScript[];
  isActive: boolean;
  running: string | null;
}>();

const emit = defineEmits<{
  run: [script: DeployScript, args: string[]];
  runWithParams: [script: DeployScript];
}>();

const selected = ref(0);

watch(() => props.scripts.length, (len) => {
  if (selected.value >= len) selected.value = Math.max(0, len - 1);
});

useInput((event) => {
  if (!props.isActive) return;
  // R16 热修：可打印字符以 type:'text' 到达（@vue-tui 0.3.0），归一为字符键名走原分发
  const name = event.type === 'text' ? (event.text.length === 1 ? event.text : undefined) : event.type === 'key' ? event.key.name : undefined;
  if (name === undefined) return;
  if (name === 'j' || name === 'down') {
    selected.value = Math.min(selected.value + 1, props.scripts.length - 1);
  } else if (name === 'k' || name === 'up') {
    selected.value = Math.max(selected.value - 1, 0);
  } else if (name === 'enter') {
    const s = props.scripts[selected.value];
    if (s) emit('run', s, []);
  } else if (name === 'p') {
    const s = props.scripts[selected.value];
    if (s) emit('runWithParams', s);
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
    <Text bold color="cyan">Deploy</Text>
    <Box v-if="scripts.length === 0" :flexDirection="'column'">
      <Text dimColor>暂无部署脚本</Text>
      <Text dimColor>按 [n] 添加项目</Text>
    </Box>
    <Box v-else :flexDirection="'column'" :marginTop="1">
      <Box
        v-for="(s, i) in scripts"
        :key="`${s.project}/${s.name}`"
        :flexDirection="'row'"
        :gap="1"
        :flexShrink="0"
      >
        <Text :color="i === selected ? 'cyan' : 'gray'">
          {{ i === selected ? '▸' : ' ' }}
        </Text>
        <Text :bold="i === selected">
          {{ s.project }}/{{ s.name }}
        </Text>
        <Text v-if="running === `${s.project}/${s.name}`" color="yellow">running...</Text>
        <Text v-else-if="s.lastResult === 'success'" color="green" dimColor>✓</Text>
        <Text v-else-if="s.lastResult === 'fail'" color="red" dimColor>✗</Text>
      </Box>
    </Box>
    <Box :flexDirection="'row'" :marginTop="1" :gap="2" :flexShrink="0">
      <Text dimColor>[Enter] run [p]arams</Text>
    </Box>
  </Box>
</template>

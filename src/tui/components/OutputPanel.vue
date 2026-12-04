<script setup lang="ts">
import { Box, Text } from '@vue-tui/runtime';
import type { LogEntry } from '../../types';

/** 全局日志面板（spec 6.4 Output）：只吃 ViewModel（logs 列表），不碰 core */
const props = defineProps<{ logs: readonly LogEntry[] }>();

const LEVEL_COLOR: Record<LogEntry['level'], 'green' | 'yellow' | 'red' | undefined> = {
  info: undefined,
  success: 'green',
  warn: 'yellow',
  error: 'red',
};
</script>

<template>
  <Box :flexDirection="'column'" :flexGrow="1" :borderStyle="'round'" :borderColor="'cyan'" :padding="1">
    <Text bold color="cyan">6. Output 输出（全局日志）</Text>
    <Text v-if="props.logs.length === 0" dimColor>（暂无日志）</Text>
    <Text v-for="(entry, i) in props.logs" :key="i" :color="LEVEL_COLOR[entry.level]">
      {{ entry.time }} [{{ entry.level }}] {{ entry.message }}
    </Text>
  </Box>
</template>

<script setup lang="ts">
import { shallowRef } from 'vue';
import { Box, Text, useInput } from '@vue-tui/runtime';
import { ScrollBox, type ScrollBoxExpose } from '@vue-tui/components';
import { keyName, PANEL_KEY_HINTS } from '../composables/useKeymap';
import type { LogEntry } from '../../types';

/**
 * 全局日志面板（spec 6.4 Output）：只吃 ViewModel（logs 列表），不碰 core。
 * 滚动/截断（T4#4 递延项）：ScrollBox 有界视口（内容超高即截断）+ 旧 TUI g/G 键位语义（g 到顶、G 回底跟随）、↑/↓ 逐行；
 * 列表上限在 useLogs（LOGS_LIMIT 环形截断），此处只管视口。
 */
const props = defineProps<{ logs: readonly LogEntry[] }>();

const scrollRef = shallowRef<ScrollBoxExpose | null>(null);

useInput((event) => {
  const name = keyName(event);
  if (name === 'up') scrollRef.value?.scrollByLines(-1);
  else if (name === 'down') scrollRef.value?.scrollByLines(1);
  else if (name === 'g') scrollRef.value?.scrollToTop();
  else if (name === 'G') scrollRef.value?.scrollToBottom();
});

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
    <ScrollBox v-else ref="scrollRef" :flexGrow="1">
      <Box :flexDirection="'column'">
        <Text v-for="(entry, i) in props.logs" :key="i" :color="LEVEL_COLOR[entry.level]" wrap="truncate">
          {{ entry.time }} [{{ entry.level }}] {{ entry.message }}
        </Text>
      </Box>
    </ScrollBox>
    <Text dimColor>{{ PANEL_KEY_HINTS.output }}</Text>
  </Box>
</template>

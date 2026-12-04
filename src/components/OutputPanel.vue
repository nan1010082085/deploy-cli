<script setup lang="ts">
import { ref, watch, nextTick, shallowRef } from 'vue';
import { Box, Text, useInput } from '@vue-tui/runtime';
import { ScrollBox, type ScrollBoxExpose } from '@vue-tui/components';
import type { LogEntry } from '../types';

const props = defineProps<{
  logs: LogEntry[];
  isActive: boolean;
}>();

const scrollRef = shallowRef<ScrollBoxExpose | null>(null);

// 新日志追加后自动滚到底部
watch(() => props.logs.length, async () => {
  await nextTick();
  scrollRef.value?.scrollToBottom();
});

useInput((event) => {
  if (!props.isActive) return;
  // R16 热修：可打印字符以 type:'text' 到达（@vue-tui 0.3.0），归一为字符键名走原分发
  const name = event.type === 'text' ? (event.text.length === 1 ? event.text : undefined) : event.type === 'key' ? event.key.name : undefined;
  if (name === undefined) return;
  if (name === 'up') scrollRef.value?.scrollByLines(-1);
  else if (name === 'down') scrollRef.value?.scrollByLines(1);
  else if (name === 'g') scrollRef.value?.scrollToTop();
  else if (name === 'G') scrollRef.value?.scrollToBottom();
}, { isActive: () => props.isActive });

function levelColor(level: LogEntry['level']) {
  return level === 'success' ? 'green'
    : level === 'error' ? 'red'
    : level === 'warn' ? 'yellow'
    : 'default';
}

function levelIcon(level: LogEntry['level']) {
  return level === 'success' ? '✓'
    : level === 'error' ? '✗'
    : level === 'warn' ? '⚠'
    : ' ';
}
</script>

<template>
  <Box
    :flexDirection="'column'"
    :borderStyle="'single'"
    :borderColor="isActive ? 'cyan' : 'gray'"
    :padding="0"
    :flexGrow="2"
    :overflow="'hidden'"
  >
    <Box :paddingX="1">
      <Text bold color="cyan">Output</Text>
    </Box>
    <ScrollBox ref="scrollRef" :flexGrow="1">
      <Box :flexDirection="'column'" :paddingX="1">
        <Box v-for="(log, i) in logs" :key="i" :flexDirection="'row'" :gap="1">
          <Text dimColor>{{ log.time }}</Text>
          <Text :color="levelColor(log.level)">{{ levelIcon(log.level) }}</Text>
          <Text :color="levelColor(log.level)" :dimColor="log.level === 'info'">{{ log.message }}</Text>
        </Box>
      </Box>
    </ScrollBox>
  </Box>
</template>

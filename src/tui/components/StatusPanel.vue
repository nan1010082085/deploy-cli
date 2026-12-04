<script setup lang="ts">
import { Box, Text, useInput } from '@vue-tui/runtime';
import { keyName, PANEL_KEY_HINTS } from '../composables/useKeymap';
import type { HealthRowVm } from '../composables/useHealth';

/**
 * Status 面板（spec 6.4）：项目健康聚合 CONTAINERS/HTTP/NGINX（口径同 CLI status 表格）。
 * 只吃 ViewModel（rows）；单行错误降级展示（检查失败/配置不可用行 + 继续，M2-T2 #10 的 UI 面）。
 */
const props = defineProps<{
  rows: readonly HealthRowVm[];
  /** 注册表级错误（加载失败单行降级展示） */
  error?: string;
}>();

const emit = defineEmits<{
  refresh: [];
}>();

useInput((event) => {
  if (keyName(event) === 'f') emit('refresh');
});
</script>

<template>
  <Box :flexDirection="'column'" :flexGrow="1" :borderStyle="'round'" :borderColor="'cyan'" :padding="1">
    <Text bold color="cyan">4. Status 状态</Text>

    <Box :flexDirection="'row'">
      <Box :width="20"><Text bold>NAME</Text></Box>
      <Box :width="16"><Text bold>CONTAINERS</Text></Box>
      <Box :width="8"><Text bold>HTTP</Text></Box>
      <Box :flexGrow="1"><Text bold>NGINX</Text></Box>
    </Box>

    <Text v-if="props.error !== undefined" color="red">加载失败: {{ props.error }}</Text>
    <Text v-else-if="props.rows.length === 0" dimColor>（暂无项目）</Text>
    <template v-for="row in props.rows" :key="row.name">
      <Box :flexDirection="'row'">
        <Box :width="20"><Text wrap="truncate">{{ row.name }}</Text></Box>
        <Box :width="16">
          <Text wrap="truncate" :color="row.error !== undefined ? 'red' : undefined">{{ row.containers }}</Text>
        </Box>
        <Box :width="8">
          <Text wrap="truncate" :color="row.http === 'FAIL' ? 'red' : row.http === '-' ? undefined : 'green'">
            {{ row.http }}
          </Text>
        </Box>
        <Box :flexGrow="1">
          <Text wrap="truncate" :color="row.nginx === '✓' ? 'green' : row.nginx === '✗' ? 'red' : undefined">
            {{ row.nginx }}
          </Text>
        </Box>
      </Box>
      <!-- 单行降级详情（CLI status 的 error 行口径），不中断后续行 -->
      <Text v-if="row.error !== undefined" color="red">{{ row.error }}</Text>
    </template>

    <Text dimColor>{{ PANEL_KEY_HINTS.status }}</Text>
  </Box>
</template>

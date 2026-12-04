<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { Box, Text, useInput } from '@vue-tui/runtime';
import { keyName, useModalGate } from '../composables/useKeymap';
import type { DeployScript } from '../../types';

/**
 * Scripts 面板（M2-T7 自 v0.1.0 DeployPanel 迁移）：j/k/Enter/p 语义原样保留；
 * p 开参数弹窗（旧 InputModal 语义：输入参数、Enter 执行、Esc 取消）。
 * 只吃 ViewModel（rows/running）；动作经 emit 交 App 接线（useScripts）。
 */
const props = defineProps<{
  rows: readonly DeployScript[];
  /** 运行中脚本 key（project/name）；null=空闲 */
  running: string | null;
}>();

const emit = defineEmits<{
  /** 执行脚本（Enter=空参、参数弹窗 Enter=带参） */
  run: [script: DeployScript, args: string[]];
  /** 重扫 deploy/（旧 r 语义，面板级 f 与 Projects/Status 一致） */
  refresh: [];
}>();

const sel = ref(0);
watch(
  () => props.rows.length,
  () => {
    sel.value = Math.min(sel.value, Math.max(0, props.rows.length - 1));
  },
);

/** 传参弹窗（旧 App paramModal 归入面板）：打开期间挂模态闸，列表键不触达 */
const paramsFor = ref<DeployScript | null>(null);
const paramsText = ref('');
const paramsOpen = computed(() => paramsFor.value !== null);
useModalGate(paramsOpen);

function closeParams(): void {
  paramsFor.value = null;
  paramsText.value = '';
}

useInput((event) => {
  const name = keyName(event);
  // 可插入文本（弹窗输入）：text 事件取全文（粘贴可入）、key 事件取 character
  const char = event.type === 'text' ? event.text : event.type === 'key' ? event.key.character : undefined;

  if (paramsOpen.value) {
    if (name === 'enter') {
      const script = paramsFor.value!;
      const args = paramsText.value.trim().split(/\s+/).filter(Boolean);
      closeParams();
      emit('run', script, args);
    } else if (name === 'escape') {
      closeParams();
    } else if (name === 'backspace') {
      paramsText.value = paramsText.value.slice(0, -1);
    } else if (char) {
      paramsText.value += char;
    }
    return;
  }

  if (props.rows.length === 0) return;
  if (name === 'j' || name === 'down') sel.value = Math.min(sel.value + 1, props.rows.length - 1);
  else if (name === 'k' || name === 'up') sel.value = Math.max(sel.value - 1, 0);
  else if (name === 'enter') emit('run', props.rows[sel.value]!, []);
  else if (name === 'p') {
    paramsFor.value = props.rows[sel.value]!;
    paramsText.value = '';
  } else if (name === 'f') emit('refresh');
});

function key(script: DeployScript): string {
  return `${script.project}/${script.name}`;
}
</script>

<template>
  <Box :flexDirection="'column'" :flexGrow="1" :borderStyle="'round'" :borderColor="'cyan'" :padding="1">
    <Text bold color="cyan">Scripts 脚本（deploy/ 目录）</Text>

    <Text v-if="props.rows.length === 0" dimColor>（暂无部署脚本）——在项目 deploy/ 目录放置 *.sh 后按 [f] 重扫</Text>

    <Box v-for="(s, i) in props.rows" :key="key(s)" :flexDirection="'row'" :flexShrink="0">
      <Box :width="2"><Text :color="i === sel ? 'cyan' : undefined">{{ i === sel ? '>' : ' ' }}</Text></Box>
      <Box :width="2">
        <Text v-if="props.running === key(s)" color="yellow">▸</Text>
        <Text v-else-if="s.lastResult === 'success'" color="green">✓</Text>
        <Text v-else-if="s.lastResult === 'fail'" color="red">✗</Text>
        <Text v-else> </Text>
      </Box>
      <Box :flexGrow="1"><Text wrap="truncate" :bold="i === sel" :color="i === sel ? 'cyan' : undefined">{{ key(s) }}</Text></Box>
      <Box :flexShrink="0"><Text v-if="props.running === key(s)" color="yellow">running...</Text></Box>
    </Box>

    <Text dimColor>j/k 选择 · Enter 执行 · p 传参执行 · f 重扫</Text>

    <!-- 传参弹窗（旧 InputModal 文案） -->
    <Box
      v-if="paramsFor"
      :flexDirection="'column'"
      :borderStyle="'round'"
      :borderColor="'cyan'"
      :padding="1"
    >
      <Text bold color="cyan">执行: {{ paramsFor.project }}/{{ paramsFor.name }}</Text>
      <Box :flexDirection="'row'" :marginTop="1" :gap="1">
        <Text dimColor>参数:</Text>
        <Text bold color="cyan">{{ paramsText }}_</Text>
      </Box>
      <Box :flexDirection="'row'" :marginTop="1">
        <Text dimColor>[Enter] 执行 [Esc] 取消</Text>
      </Box>
    </Box>
  </Box>
</template>

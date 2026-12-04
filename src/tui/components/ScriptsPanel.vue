<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { Box, Text, useInput } from '@vue-tui/runtime';
import { keyName, useModalGate } from '../composables/useKeymap';
import { useListWindow } from '../composables/useListWindow';
import ConfirmModal from './ConfirmModal.vue';
import type { DeployScript } from '../../types';

/**
 * Scripts 脚本浮层（R20：spec §6.5 脚本执行并入项目动作——Projects 面板 r 打开，扫描选中项目 deploy/）。
 * 能力迁移自 v0.1.0 DeployPanel：j/k/Enter/p（传参弹窗=旧 InputModal 语义）。
 * R21 确认闸：脚本执行=任意 shell，Enter/传参执行一律经 ConfirmModal 确认后才 emit。
 * 只吃 ViewModel（project/rows/running）；动作经 emit 交 App 接线（useScripts）。
 * 挂模态闸（R17 机制）：浮层打开期间全局键 1-6/q/? 停用；Esc 返回（关闭浮层）。
 */
const props = defineProps<{
  /** 项目动作的目标项目（浮层标题/扫描范围） */
  project: string;
  rows: readonly DeployScript[];
  /** 运行中脚本 key（project/name）；null=空闲 */
  running: string | null;
}>();

const emit = defineEmits<{
  /** 执行脚本（R21 确认后才发出） */
  run: [script: DeployScript, args: string[]];
  /** 重扫该项目 deploy/（f） */
  refresh: [];
  /** 关闭浮层（Esc） */
  close: [];
}>();

useModalGate(() => true);

const sel = ref(0);
// R23：长列表滚动视口（行恒 ≤ 容量，选中恒可见）
const { win, visible, hint } = useListWindow(() => props.rows, sel);
watch(
  () => props.rows.length,
  () => {
    sel.value = Math.min(sel.value, Math.max(0, props.rows.length - 1));
  },
);

/** 传参弹窗（旧 InputModal 语义）：输入参数、Enter 转确认弹窗、Esc 取消 */
const paramsFor = ref<DeployScript | null>(null);
const paramsText = ref('');
const paramsOpen = computed(() => paramsFor.value !== null);

/** 执行确认挂起（R21：任意 shell）；挂起期间列表键位全部停用 */
const pending = ref<{ script: DeployScript; args: string[] } | null>(null);
const confirmMessage = computed(() => {
  if (pending.value === null) return '';
  const { script, args } = pending.value;
  const key = `${script.project}/${script.name}`;
  return args.length > 0 ? `确认执行脚本 ${key}（参数: ${args.join(' ')}）？` : `确认执行脚本 ${key}？`;
});

function closeParams(): void {
  paramsFor.value = null;
  paramsText.value = '';
}

useInput((event) => {
  if (pending.value !== null) return; // 确认弹窗独占输入（ConfirmModal 收 y/n/enter/escape）
  const name = keyName(event);
  // 可插入文本（弹窗输入）：text 事件取全文（粘贴可入）、key 事件取 character
  const char = event.type === 'text' ? event.text : event.type === 'key' ? event.key.character : undefined;

  if (paramsOpen.value) {
    if (name === 'enter') {
      const script = paramsFor.value!;
      const args = paramsText.value.trim().split(/\s+/).filter(Boolean);
      closeParams();
      pending.value = { script, args }; // R21：执行前转确认弹窗
    } else if (name === 'escape') {
      closeParams();
    } else if (name === 'backspace') {
      paramsText.value = paramsText.value.slice(0, -1);
    } else if (char) {
      paramsText.value += char;
    }
    return;
  }

  if (name === 'escape') {
    emit('close');
    return;
  }
  if (props.rows.length === 0) return;
  if (name === 'j' || name === 'down') sel.value = Math.min(sel.value + 1, props.rows.length - 1);
  else if (name === 'k' || name === 'up') sel.value = Math.max(sel.value - 1, 0);
  else if (name === 'enter') pending.value = { script: props.rows[sel.value]!, args: [] };
  else if (name === 'p') {
    paramsFor.value = props.rows[sel.value]!;
    paramsText.value = '';
  } else if (name === 'f') emit('refresh');
}, { isActive: () => pending.value === null });

function onConfirm(): void {
  const p = pending.value;
  pending.value = null;
  if (p !== null) emit('run', p.script, p.args);
}

function key(script: DeployScript): string {
  return `${script.project}/${script.name}`;
}
</script>

<template>
  <Box :flexDirection="'column'" :flexGrow="1" :borderStyle="'round'" :borderColor="'cyan'" :padding="1">
    <Text bold color="cyan">Scripts 脚本 — {{ props.project }}（deploy/ 目录）</Text>

    <Text v-if="props.rows.length === 0" dimColor>（暂无部署脚本）——在项目 deploy/ 目录放置 *.sh 后按 [f] 重扫</Text>

    <Box v-for="(s, i) in visible" :key="key(s)" :flexDirection="'row'" :flexShrink="0">
      <Box :width="2"><Text :color="win.start + i === sel ? 'cyan' : undefined">{{ win.start + i === sel ? '>' : ' ' }}</Text></Box>
      <Box :width="2">
        <Text v-if="props.running === key(s)" color="yellow">▸</Text>
        <Text v-else-if="s.lastResult === 'success'" color="green">✓</Text>
        <Text v-else-if="s.lastResult === 'fail'" color="red">✗</Text>
        <Text v-else> </Text>
      </Box>
      <Box :flexGrow="1"><Text wrap="truncate" :bold="win.start + i === sel" :color="win.start + i === sel ? 'cyan' : undefined">{{ key(s) }}</Text></Box>
      <Box :flexShrink="0"><Text v-if="props.running === key(s)" color="yellow">running...</Text></Box>
    </Box>
    <Text v-if="hint !== undefined" dimColor>{{ hint }}</Text>

    <Text dimColor>j/k 选择 · Enter 执行 · p 传参执行 · f 重扫 · Esc 返回</Text>

    <!-- 传参弹窗（旧 InputModal 文案；R23：absolute 出列布局——旧 InputModal 同款，防长列表挤压）。
         立规矩（M2 终审收口）：凡 absolute 出列的浮层一律带背景+显式色——backgroundColor 铺满防下层行透字，
         文案显式着色（标题黄/正文白/键位白+dim）双主题可读，照抄 ConfirmModal 模式。 -->
    <Box
      v-if="paramsFor"
      :flexDirection="'column'"
      :borderStyle="'round'"
      :borderColor="'cyan'"
      :padding="1"
      :width="60"
      :position="'absolute'"
      :top="3"
      :left="4"
      backgroundColor="black"
    >
      <Text bold color="yellow">执行: {{ paramsFor.project }}/{{ paramsFor.name }}</Text>
      <Box :flexDirection="'row'" :marginTop="1" :gap="1">
        <Text color="white">参数:</Text>
        <Text bold color="white">{{ paramsText }}_</Text>
      </Box>
      <Box :flexDirection="'row'" :marginTop="1">
        <Text color="white" dimColor>[Enter] 执行 [Esc] 取消</Text>
      </Box>
    </Box>

    <!-- 执行确认（R21：任意 shell，y 确认才执行） -->
    <ConfirmModal
      :visible="pending !== null"
      :message="confirmMessage"
      @confirm="onConfirm"
      @cancel="pending = null"
    />
  </Box>
</template>

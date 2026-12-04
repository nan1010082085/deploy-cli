<script setup lang="ts">
import { ref, watch } from 'vue';
import { Box, Text, useInput } from '@vue-tui/runtime';

const props = defineProps<{
  title: string;
  fields: { key: string; label: string; placeholder?: string; default?: string }[];
  visible: boolean;
}>();

const emit = defineEmits<{
  submit: [values: Record<string, string>];
  cancel: [];
}>();

const values = ref<Record<string, string>>({});
const fieldIdx = ref(0);

watch(() => props.visible, (v) => {
  if (v) {
    values.value = {};
    for (const f of props.fields) {
      values.value[f.key] = f.default || '';
    }
    fieldIdx.value = 0;
  }
});

useInput((event) => {
  if (!props.visible) return;
  // R16 热修：可打印字符以 type:'text' 到达（@vue-tui 0.3.0）——name 归一字符键名、char 归一可插入文本
  const name = event.type === 'text' ? (event.text.length === 1 ? event.text : undefined) : event.type === 'key' ? event.key.name : undefined;
  const char = event.type === 'text' ? event.text : event.type === 'key' ? event.key.character : undefined;
  if (name === 'escape') {
    emit('cancel');
    return;
  }
  if (name === 'enter') {
    emit('submit', { ...values.value });
    return;
  }
  if (name === 'tab') {
    fieldIdx.value = (fieldIdx.value + 1) % props.fields.length;
    return;
  }
  if (name === 'backspace') {
    const key = props.fields[fieldIdx.value].key;
    values.value[key] = values.value[key].slice(0, -1);
    return;
  }
  // 文本输入
  if (char) {
    const key = props.fields[fieldIdx.value].key;
    values.value[key] += char;
  }
}, { isActive: () => props.visible });
</script>

<template>
  <Box
    v-if="visible"
    :flexDirection="'column'"
    :borderStyle="'round'"
    :borderColor="'cyan'"
    :padding="1"
    :width="60"
    :position="'absolute'"
    :top="2"
    :left="2"
  >
    <Text bold color="cyan">{{ title }}</Text>
    <Box :flexDirection="'column'" :marginTop="1" :gap="1">
      <Box v-for="(f, i) in fields" :key="f.key" :flexDirection="'row'" :gap="1">
        <Text :color="i === fieldIdx ? 'cyan' : 'gray'" :bold="i === fieldIdx">
          {{ i === fieldIdx ? '▸' : ' ' }}
        </Text>
        <Text dimColor>{{ f.label }}:</Text>
        <Text :bold="i === fieldIdx">
          {{ values[f.key] || '' }}
          <Text v-if="i === fieldIdx" color="cyan">_</Text>
        </Text>
      </Box>
    </Box>
    <Box :flexDirection="'row'" :marginTop="1" :gap="2">
      <Text dimColor>[Enter] 确认 [Esc] 取消 [Tab] 切换字段</Text>
    </Box>
  </Box>
</template>

<script setup lang="ts">
import { computed } from 'vue';

const props = defineProps<{ text: string; terms: readonly string[]; caseSensitive?: boolean }>();

interface TextPart {
  text: string;
  matched: boolean;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const parts = computed<TextPart[]>(() => {
  const terms = [...new Set(props.terms.filter(Boolean))]
    .sort((left, right) => right.length - left.length)
    .map(escapeRegExp);
  if (!terms.length) return [{ text: props.text, matched: false }];

  return props.text
    .split(new RegExp(`(${terms.join('|')})`, props.caseSensitive ? 'g' : 'gi'))
    .map((text, index) => ({ text, matched: index % 2 === 1 }))
    .filter((part) => part.text.length > 0);
});
</script>

<template>
  <template v-for="(part, index) in parts" :key="index">
    <mark v-if="part.matched" class="settings-search-match">{{ part.text }}</mark>
    <template v-else>{{ part.text }}</template>
  </template>
</template>

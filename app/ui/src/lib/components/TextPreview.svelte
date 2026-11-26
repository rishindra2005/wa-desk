<script lang="ts">
  import FindBar from "./FindBar.svelte";
  import { findAll, isFindKey, segments } from "../utils/find";

  let { text }: { text: string } = $props();

  let findOpen = $state(false);
  let query = $state("");
  let current = $state(-1);
  let root: HTMLDivElement | undefined = $state();
  let preEl: HTMLPreElement | undefined = $state();

  const hits = $derived(findAll(text, query));

  $effect(() => {
    void query;
    current = hits.length > 0 ? 0 : -1;
  });

  $effect(() => {
    if (current < 0 || !root) return;
    root.querySelector(`[data-hit="${current}"]`)?.scrollIntoView({ block: "center" });
  });

  $effect(() => {
    const h = (e: KeyboardEvent) => {
      if (!isFindKey(e) || !root) return;
      const dialogs = document.querySelectorAll('[role="dialog"]');
      const dialog = root.closest('[role="dialog"]');
      const inActiveDialog = dialog !== null && dialogs[dialogs.length - 1] === dialog;
      if (!root.contains(document.activeElement) && !inActiveDialog) return;

      e.preventDefault();
      e.stopImmediatePropagation();
      if (findOpen) {
        const input = root.querySelector<HTMLInputElement>('[data-testid="find-input"]');
        input?.focus();
        input?.select();
      } else {
        findOpen = true;
      }
    };
    window.addEventListener("keydown", h, true);
    return () => window.removeEventListener("keydown", h, true);
  });

  function next() {
    if (hits.length === 0) return;
    current = current < 0 ? 0 : (current + 1) % hits.length;
  }

  function prev() {
    if (hits.length === 0) return;
    current = current <= 0 ? hits.length - 1 : current - 1;
  }

  function closeFind() {
    findOpen = false;
    query = "";
    current = -1;
    preEl?.focus();
  }
</script>

<div class="flex min-h-0 flex-1 flex-col" bind:this={root}>
  {#if findOpen}
    <FindBar bind:query count={hits.length} {current} onnext={next} onprev={prev} onclose={closeFind} />
  {/if}
  <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
  <pre bind:this={preEl} class="min-h-0 flex-1 select-text overflow-auto whitespace-pre-wrap p-4 font-mono text-xs" tabindex="0" data-testid="text-preview">{#each segments(text, hits) as s, i (i)}{#if s.hit >= 0}<mark class="find-hit {s.hit === current ? 'find-current' : ''}" data-hit={s.hit}>{s.text}</mark>{:else}{s.text}{/if}{/each}</pre>
</div>

<style>
  :global(mark.find-hit) {
    background: rgb(250 204 21 / 0.45);
    color: inherit;
    border-radius: 2px;
  }
  :global(mark.find-hit.find-current) {
    background: rgb(249 115 22 / 0.7);
  }
</style>

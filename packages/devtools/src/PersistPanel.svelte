<script>
  const { theme, devtoolsOpen, draw, erase } = $props();
  let element;

  $effect(() => {
    draw(element, { theme, devtoolsOpen });
  });
  $effect(() => () => erase(element));
</script>

<div bind:this={element} style:height="100%"></div>

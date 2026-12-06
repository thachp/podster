// Run by ../check.cjs, in sorted file order, against the one page load all the checks share. See check.cjs.
module.exports = ({ src, indexHtml, views, section }) => {
// Inline editing and Markdown
__t.S.drawer = null; __t.S.palette = false; __t.S.modal = null; __t.S.taskId = 21; location.hash = '#task'; __t.fromHash();
if (html.indexOf('data-act="inl-open"') < 0 || html.indexOf('<strong>New</strong>') < 0 || html.indexOf('<code>60+</code>') < 0) throw new Error('task md');
__t.S.inl = { w: 'task', f: 'ask', mode: 'preview', val: '# Hi\n- [x] done\n- [ ] todo\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n\n```\ncode <b>\n```\n[x](javascript:alert(1)) [ok](https://example.com) <script>bad</script>' }; __t.render();
if (html.indexOf('mdh1') < 0 || html.indexOf('type="checkbox" disabled checked') < 0 || html.indexOf('<table>') < 0 || html.indexOf('<pre><code>code &lt;b&gt;') < 0) throw new Error('md render');
if (html.indexOf('javascript:') >= 0 && html.indexOf('href="javascript') >= 0) throw new Error('md js link');
if (html.indexOf('<script>bad') >= 0) throw new Error('md raw html');
if (html.indexOf('href="https://example.com"') < 0) throw new Error('md link');
__t.S.inl = { w: 'task', f: 'title', mode: 'write', val: 'New title' }; __t.render(); if (html.indexOf('id="inl-in"') < 0) throw new Error('title editor');
__t.S.inl = null; __t.S.taskId = 18; location.hash = '#task'; __t.fromHash(); if (html.indexOf('inl locked') < 0) throw new Error('locked task');
location.hash = '#brief'; __t.fromHash(); if ((html.match(/data-act="inl-open"/g) || []).length !== 2 || html.indexOf('<table>') < 0) throw new Error('brief inline');
__t.S.inl = { w: 'brief', f: 'context', mode: 'preview', val: '- one\n- [ ] two' }; __t.render(); if (html.indexOf('<li>one</li>') < 0 || html.indexOf('type="checkbox"') < 0) throw new Error('brief md preview');
__t.S.inl = null;
console.log('INL-OK');
};

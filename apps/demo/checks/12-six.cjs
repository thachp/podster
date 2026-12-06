// Run by ../check.cjs, in sorted file order, against the one page load all the checks share. See check.cjs.
module.exports = ({ src, indexHtml, views, section }) => {
// Code view, delete, one list, drag markup, keys/theme
__t.S.palette = false; __t.S.modal = null; __t.S.drawer = null; __t.S.tasks.find((t) => t.id === 18).stage = 'review'; __t.S.notes[0].st = 'open';
__t.S.rv.view = 'code'; location.hash = '#review'; __t.fromHash(); if (html.indexOf('class="difft"') < 0 || html.indexOf('class="inote') < 0 || html.indexOf('data-act="note-add"') < 0) throw new Error('code view');
__t.S.rv.file = 'tests/orders.test.ts'; __t.render(); if (html.indexOf('adds an order') < 0) throw new Error('file switch');
__t.S.rv.view = 'preview'; __t.render(); if (html.indexOf('class="stagewrap"') < 0) throw new Error('preview back');
__t.S.delAsk = 'room'; __t.S.setTab = 'general'; location.hash = '#settings'; __t.fromHash(); if (html.indexOf('recoverable copy for up to 7 days') < 0 || html.indexOf('data-act="del-yes" disabled') < 0) throw new Error('room delete');
__t.S.delText = 'Customer order tracker'; __t.render(); if (html.indexOf('data-act="del-yes" disabled') >= 0) throw new Error('delete enable');
__t.S.delAsk = 'account'; __t.S.delText = ''; location.hash = '#me'; __t.fromHash(); if (html.indexOf('delete my account') < 0 || html.indexOf('Appearance') < 0) throw new Error('account delete');
__t.S.delAsk = null; __t.S.roomGone = true; location.hash = '#rooms'; __t.fromHash(); if (html.indexOf('was deleted') < 0 || html.indexOf('href="#home"') >= 0 && html.indexOf('roomrow" href="#home"') >= 0) throw new Error('room gone'); __t.S.roomGone = false;
for (const r of ['k-all']) { location.hash = '#' + r; __t.fromHash(); if (html.indexOf('data-act="ev-go"') < 0) throw new Error(r); }
location.hash = '#home'; __t.fromHash(); if (html.indexOf('href="#all"') >= 0 || html.indexOf('>One list<') >= 0 || html.indexOf('data-s="all"') < 0) throw new Error('one list removed, scope switch kept'); location.hash = '#all'; __t.fromHash(); if (__t.S.route !== 'home') throw new Error('old #all link lands on Today');
__t.S.view = 'board'; location.hash = '#board'; __t.fromHash(); if (html.indexOf('draggable="true"') < 0 || html.indexOf('data-col="planned"') < 0) throw new Error('drag markup');
__t.S.modal = 'keys'; __t.render(); if (html.indexOf('Keyboard shortcuts') < 0 || html.indexOf('class="kb"') < 0) throw new Error('keys'); __t.S.modal = null;
console.log('SIX-OK');
};

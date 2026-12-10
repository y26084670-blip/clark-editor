import test, {after} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'vite';

const server = await createServer({configFile:false, server:{middlewareMode:true,hmr:false},
    appType:'custom', optimizeDeps:{noDiscovery:true,include:[]}});
after(() => server.close());
const {TableBuilder} = await server.ssrLoadModule('/src/tabulator/builders/TableBuilder.js');
const {modelToRows, rowsToModel} = await server.ssrLoadModule('/src/tabulator/converters/modelConverter.js');
const elements = (await server.ssrLoadModule('/src/services/schemas/elements.schema.js')).default;
const regions = (await server.ssrLoadModule('/src/services/schemas/regions.schema.js')).default;
const originalDocument = globalThis.document;
globalThis.document = {createElement: tagName => ({tagName, style:{}, classList:{add(){}},
    set innerHTML(value) { assert.fail('Tooltip must use textContent: '+value); }})};
after(() => { if (originalDocument === undefined) delete globalThis.document; else globalThis.document=originalDocument; });

function cell(row, {clipped=false, editing=false}={}) {
    const element={textContent:row.name, clientWidth:100, scrollWidth:clipped?200:100,
        clientHeight:20,scrollHeight:20,querySelector:()=>null,
        classList:{contains:()=>editing}};
    return {getRow:()=>({getData:()=>row}),getField:()=>'name',getValue:()=>row.name,getElement:()=>element};
}

for (const [kind,schema] of [['elements',elements],['regions',regions]]) {
    test(`${kind}: every value cell and number column expose the source row number`, () => {
        assert.equal(schema.config.rowNumberTooltip,true);
        const rows=modelToRows(schema,[{name:'Первый'},{name:'Второй'}]);
        const config=TableBuilder.buildValueColumnConfig(schema);
        assert.equal(config.tooltip(null,cell(rows[1])).textContent,'Строка №2');
        const number=TableBuilder.buildColumns(schema).find(c=>c.field==='rowLabel');
        assert.equal(number.tooltip(null,cell(rows[0])).textContent,'Строка №1');
        const reordered=modelToRows(schema,rowsToModel(schema,[rows[1],rows[0]]));
        assert.equal(reordered[0].name,'Второй');
        assert.equal(config.tooltip(null,cell(reordered[0])).textContent,'Строка №1');
        const deleted=modelToRows(schema,rowsToModel(schema,[reordered[1]]));
        assert.equal(config.tooltip(null,cell(deleted[0])).textContent,'Строка №1');
    });
}

test('row numbers preserve full clipped text as safe text and hide while editing', () => {
    const config=TableBuilder.buildValueColumnConfig(elements);
    const row={rowLabel:21,name:'<img src=x onerror=alert(1)>'};
    assert.equal(config.tooltip(null,cell(row,{clipped:true})).textContent,
        'Строка №21\n'+row.name);
    assert.equal(config.tooltip(null,cell(row,{editing:true})), '');
    row.rowLabel=12;
    assert.equal(config.tooltip(null,cell(row)).textContent,'Строка №12');
});

test('other record schemas retain existing overflow-only tooltips', () => {
    const schema={...elements,config:{...elements.config,rowNumberTooltip:false}};
    const config=TableBuilder.buildValueColumnConfig(schema);
    assert.equal(config.tooltip(null,cell({rowLabel:2,name:'Имя'})), '');
    assert.equal(config.tooltip(null,cell({rowLabel:2,name:'Длинное имя'},{clipped:true})).textContent,'Длинное имя');
});

async function loadSchema(name) {
    return (await server.ssrLoadModule(`/src/services/schemas/${name}.schema.js`)).default;
}

function headerText(column) {
    const tip = column.headerTooltip;
    return typeof tip === 'function' ? tip().textContent : tip;
}

test('header tooltips preserve explicit line breaks as safe DOM text', () => {
    const description = "Роль элемента в расчетах:\n<img src=x onerror=alert(1)>\nVirtual";
    const schema = {...elements, properties:{targ:{...elements.properties.targ, description}}};
    const column = TableBuilder.buildColumns(schema).find(c => c.field === 'targ');
    const tooltip = column.headerTooltip();
    assert.equal(tooltip.tagName, 'div');
    assert.equal(tooltip.textContent, `(targ) ${description}`);
    assert.equal(tooltip.style.whiteSpace, 'pre-line');
});

test('General parameter labels show saved keys and preserve help on the offset label', async () => {
    const general = await loadSchema('general');
    const column = TableBuilder.buildColumns(general).find(c => c.field === 'rowLabel');
    const labelTip = name => column.tooltip({}, cell({property:name})).textContent;
    for (const [name, property] of Object.entries(general.properties)) {
        const expected = name === 'forceFaceOffset' ? `(${name}) ${property.description}` : name;
        assert.equal(labelTip(name), expected);
    }
    assert.match(labelTip('measurementCoils'), /indCoil, wCoil, name в kvs\.txt и tks\.txt/);
    assert.equal(column.tooltip({target:{closest:() => true}}, cell({property:'forceFaceOffset'})), '');
});

test('element and region headers identify stored paths, computed inputs and record numbers', () => {
    for (const schema of [elements, regions]) {
        const columns = TableBuilder.buildColumns(schema);
        assert.equal(headerText(columns[0]), `Порядковый номер записи в ${schema.config.file}`);
        for (const column of columns.slice(1)) {
            const property = schema.properties[column.field];
            const keys = property.compute?.dependencies.map(key => schema.properties[key].storageKey ?? key);
            const source = keys ? `по ${keys.join(', ')}` : property.storageKey ?? column.field;
            assert.equal(headerText(column), `(${source}) ${property.description}`);
        }
        assert.match(headerText(columns.find(c => c.field === 'symVi')), /^\(sym\.vi\) /);
    }
});

test('impulse, motion and material headers only annotate the requested columns', async () => {
    for (const [schemaName, sources] of [
        ['amps', {impuls:'impuls'}],
        ['moves', {angle:'angle', position:'position'}],
        ['fmmLibrary', {name:'xapName в kvs.txt', hip:'hip'}],
        ['htsLibrary', {}],
    ]) {
        const schema = await loadSchema(schemaName);
        const columns = TableBuilder.buildColumns(schema);
        assert.equal(headerText(columns[0]), undefined);
        for (const column of columns.slice(1)) {
            const name = column.field;
            const property = schema.properties[name] ?? schema.views.references[name];
            const expected = sources[name] ? `(${sources[name]}) ${property.description}` : property.description;
            assert.equal(headerText(column), expected, `${schemaName}.${name}`);
        }
    }
});

test('the three MHJ component headers share the bare JSON key while other array views keep their headers', async () => {
    const {TableView} = await server.ssrLoadModule('/src/tabulator/views/TableView.js');
    const mhj = await loadSchema('mhj');
    const fmm = await loadSchema('fmmLibrary');
    function arrayColumns(schema, name, primary) {
        const property = schema.properties[name];
        const view = new TableView(property, {getSchema:() => schema}, {primary});
        view.presentation = {columns:property.columns};
        return view.buildColumns();
    }
    const columns = arrayColumns(mhj, 'v', true);
    assert.deepEqual(columns.slice(-3).map(headerText), ['v', 'v', 'v']);
    assert.deepEqual(columns.slice(0, -3).map(headerText), mhj.properties.v.computedView.columns.map(c => c.description));
    assert.ok(arrayColumns(fmm, 'tabl', true).every(c => c.headerTooltip === undefined));
    assert.ok(arrayColumns(mhj, 'v', false).slice(-3).every(c => c.headerTooltip === undefined));
});

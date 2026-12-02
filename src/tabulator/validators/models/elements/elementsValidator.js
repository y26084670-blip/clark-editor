import { isForcePanel } from "../../../../services/generator/forceSurfaceMotion.js";
import { modelGeometrySettings } from "../../../../services/solver/geometryValidationSettings.js";
import { validateSubdivision } from "../../../../services/solver/hexSubdivision.js";
import { buildGeometryTimeModel } from "../../../../services/visualization/geometryTimeModel.js";
import { kvFlags } from "../../../../services/solver/kvDerived.js";
import { validateElementReferences } from "../../../../services/modelReferenceValidation.js";
import {
    createError,
    createWarning,
    createSuccess,
} from "../../common/createDiagnostic.js";
import { TABS } from "../../../../services/schemas/common/constants.js";
import { ELEMENT_NAME_CONSTRAINTS } from "../../../../services/schemas/common/elementNameConstraints.js";
import { validateConstraintValue } from "../../types/constraintValidator.js";
import {
    unpackKvVertices,
    validateKvVerticesDetailed,
}
    from "../../../../services/solver/geometryKv.js";
import { validateElementMaterialReferences }
    from "../../../../services/materialReferenceValidation.js";
import { analyzeMed, medDiagnostics } from "../../../../services/medAnalysisService.js";

const GEO_SHAPE = Object.freeze({
    property: "geo",
    storagePath: "geo",
    rows: 8,
    columns: 3,
});

const FIXED_ARRAY_SHAPES = Object.freeze([
    { property: "symVi", storagePath: "sym.vi", rows: 3, columns: 1 },
    { property: "symR0", storagePath: "sym.r0", rows: 3, columns: 1 },
    GEO_SHAPE,
    { property: "dr", storagePath: "dr", rows: 3, columns: 1 },
    { property: "dp", storagePath: "dp", rows: 3, columns: 1 },
    { property: "vkan", storagePath: "vkan", rows: 3, columns: 1 },
    { property: "med", storagePath: "med", rows: 6, columns: 1 },
]);

const VALID_TARG = new Set([0, 1, 2, 3]);
const VALID_MODEL = new Set([0, 1, 2]);
const VALID_GEO_TYPE = new Set([0, 1, 2, 3, 4]);

const GEOMETRY_CHECK_DIAGNOSTICS = Object.freeze([
    ["orientation", "Обратная ориентация или инверсия якобиана ШГ: исправьте нумерацию/геометрию"],
    ["jacobian", "Вырожденный якобиан внутри объёма ШГ"],
    ["certified", "Не удалось подтвердить знак якобиана во всей области ШГ"],
    ["volume", "ШГ не имеет положительного конечного 3D-объёма"],
]);

const UNPACK_DIAGNOSTICS = Object.freeze({
    1: Object.freeze({
        1: "Параметры сектора не задают поддерживаемую конфигурацию граней",
        2: "Параметры радиального сектора имеют недопустимый порядок координат",
        21: "В осевом секторе x4 не меньше x2",
        22: "В осевом секторе r1 больше r4",
        23: "В осевом секторе r2 больше r3",
    }),
    2: Object.freeze({
        1: "Прямоугольная призма содержит неположительный размер Lx, Ly или Lz",
    }),
    3: Object.freeze({
        1: "Усечённая пирамида содержит неположительный размер Hx, Ly, Lz, Ly2 или Lz2",
    }),
    4: Object.freeze({
        1: "Пирамида содержит неположительный размер L15, L37 или DY",
    }),
});

export function elementsValidator(
    service,
    diagnostics,
    context = {},
) {
    const elements = service.getModel()[TABS.ELEMENTS.id];
    if (!Array.isArray(elements)) return;
    validateElementReferences(service.getModel(), diagnostics);

    validateArrayShapes(elements, diagnostics);
    validateRecordRules(elements, diagnostics);
    const model = service.getModel();
    const med = model.general?.useMED !== false && model.general?.countTimeSteps !== 0 ? analyzeMed(model) : null;
    const geometryConfig = modelGeometrySettings(model);
    if (geometryConfig && geometryConfig.invalid.length === 0) {
        validateGeometry(model, diagnostics, geometryConfig.settings, med);
    }
    validateRecordOrder(elements, diagnostics);
    validateElementMaterialReferences(
        elements,
        context.materialCatalog,
        diagnostics,
    );
    if (model.general?.evalForce) {
        const externalFaces = model.general.forceFaceOffset > 0;
        const panels = new Set();
        if (!externalFaces) {
            for (const region of model.regions ?? []) {
                if (isForcePanel(region)) panels.add(region.forceGroup ?? 0);
            }
        }
        const targets = new Set();
        elements.forEach((row, i) => {
            if (!(row.take > 0)) return;
            if (row.targ === 3) {
                diagnostics.push(createError({tab:TABS.ELEMENTS,row:i+1,property:"take",
                    message:"Виртуальный элемент должен иметь группу 0."}));
                return;
            }
            if (!externalFaces && !targets.has(row.take) && !panels.has(row.take)) {
                diagnostics.push(createError({tab:TABS.ELEMENTS,row:i+1,property:"take",
                    message:`Для группы ${row.take} нет силовых площадок. На вкладке «Области» создайте замкнутую оболочку или назначьте её площадкам номер ${row.take} в столбце «Силовая группа».`}));
            }
            targets.add(row.take);
        });
        if (!externalFaces && !targets.size && !panels.has(0)) {
            diagnostics.push(createWarning({tab:TABS.REGIONS,property:"forceGroup",
                message:"Для расчёта по полному полю задайте на вкладке «Области» силовые площадки с номером 0."}));
        } else if (externalFaces && targets.size) {
            diagnostics.push(createSuccess("При положительном отступе силовую поверхность строит решатель по внешним граням. Площадки для расчёта силы задавать не требуется."));
        } else if (!externalFaces && targets.size && [...targets].every(id => panels.has(id))) {
            diagnostics.push(createSuccess("Для каждой положительной группы найдены площадки. На вкладке «Области» проверьте вручную охват группы, замкнутость оболочки и направление нормалей."));
        }
        for (const [a,b] of context.forceClosePairs ?? []) {
            diagnostics.push(createError({tab:TABS.ELEMENTS,row:a+1,property:"take",
                message:`Элементы №${a+1} и №${b+1} принадлежат разным группам ${elements[a].take} и ${elements[b].take}. ` +
                    (externalFaces ? "Для внешних ЭП между группами нужен воздушный зазор." :
                        `Недостаточный зазор при заданном минимуме ${model.general.forceGroupMinGap ?? 2} мм.`)}));
        }
    } else if (!(model.general?.forceFaceOffset > 0) && elements.some(row => row.targ !== 3 && row.take > 0)) {
        diagnostics.push(createSuccess("Силовые группы заданы. Для расчёта включите «Сила: Вычисление силы/момента» и на вкладке «Области» задайте площадкам оболочек номера групп."));
    }
    if (med) diagnostics.push(...medDiagnostics(med));
}

function validateRecordRules(elements, diagnostics) {
    elements.forEach((record, index) => {
        if (typeof record?.name !== "string"
            || !validateConstraintValue(record.name, ELEMENT_NAME_CONSTRAINTS)) {
            diagnostics.push(createError({
                tab: TABS.ELEMENTS,
                row: index + 1,
                property: "name",
                message: "название элемента должно содержать хотя бы один непробельный символ",
            }));
        }

        validateSymmetryPair({
            diagnostics,
            index,
            record,
            stepProperty: "symYl",
            countProperty: "symLs",
            multipleMessage:
                "при наличии локальных образов следует задать "
                + "ненулевой угол симметрии (шаг по углу)",
            unusedMessage:
                "при отсутствии локальных образов задавать "
                + "угол симметрии (шаг по углу) излишне",
        });
        validateSymmetryPair({
            diagnostics,
            index,
            record,
            stepProperty: "symYa",
            countProperty: "symAs",
            multipleMessage:
                "при наличии азимутальных образов следует задать "
                + "ненулевой угол симметрии (шаг по углу)",
            unusedMessage:
                "при отсутствии азимутальных образов задавать угол "
                + "симметрии (шаг по углу) излишне",
        });
        validateSymmetryPair({
            diagnostics,
            index,
            record,
            stepProperty: "symTx",
            countProperty: "symPs",
            multipleMessage:
                "при наличии периодических образов следует "
                + "задать ненулевой шаг вдоль оси",
            unusedMessage:
                "при отсутствии периодических образов задавать "
                + "шаг вдоль оси излишне",
        });

        if (Number.isFinite(record?.rv) && record.rv < 0) {
            diagnostics.push(createError({
                tab: TABS.ELEMENTS,
                row: index + 1,
                property: "rv",
                message:
                    "электропроводность не может быть отрицательной",
            }));
        }

        if (record?.targ === 0 && record.rv === 0 && !kvFlags(record).mv) {
            diagnostics.push(createError({
                tab: TABS.ELEMENTS,
                row: index + 1,
                property: "targ",
                message:
                    "элемент с назначением Unknown не может быть "
                    + "немагнитным при нулевой электропроводности",
            }));
        }

        validateDiscretization(record, index, diagnostics);
    });
}

function validateSymmetryPair({
    diagnostics,
    index,
    record,
    stepProperty,
    countProperty,
    multipleMessage,
    unusedMessage,
}) {
    const step = record?.[stepProperty];
    const count = record?.[countProperty];
    if (!Number.isFinite(step) || !Number.isInteger(count)) return;

    if (step === 0 && count > 1) {
        diagnostics.push(createError({
            tab: TABS.ELEMENTS,
            row: index + 1,
            property: stepProperty,
            message: multipleMessage,
        }));
    } else if (step !== 0 && count === 1) {
        diagnostics.push(createWarning({
            tab: TABS.ELEMENTS,
            row: index + 1,
            property: stepProperty,
            message: unusedMessage,
        }));
    }
}

function validateDiscretization(record, index, diagnostics) {
    if (!hasCompleteShape(record?.dp, { rows: 3, columns: 1 })) return;

    record.dp.forEach((row, directionIndex) => {
        const value = row[0];
        if (Number.isInteger(value) && value >= 1) return;

        diagnostics.push(createError({
            tab: TABS.ELEMENTS,
            row: index + 1,
            property: "dp",
            message:
                `разбиение D${directionIndex + 1} должно быть задано `
                + "положительным целым числом",
        }));
    });
}

function validateArrayShapes(elements, diagnostics) {
    elements.forEach((record, index) => {
        for (const shape of FIXED_ARRAY_SHAPES) {
            if (hasCompleteShape(record?.[shape.property], shape)) {
                continue;
            }

            diagnostics.push(
                createError({
                    tab: TABS.ELEMENTS,
                    row: index + 1,
                    property: shape.property,
                    message:
                        "Массив '" + shape.storagePath + "' должен содержать "
                        + shape.rows + " × " + shape.columns
                        + " заполненных значений",
                })
            );
        }
    });
}

function validateGeometry(model, diagnostics, settings, med) {
    const blocks = [];
    const cast = settings.doubleFloat ? Number : Math.fround;
    model.elements.forEach((record, index) => {
        if (
            !VALID_GEO_TYPE.has(record?.geoType)
            || !hasCompleteShape(record?.geo, GEO_SHAPE)
        ) {
            return;
        }

        const unpacked = unpackKvVertices(
            record.geo.flat().map(cast),
            record.geoType,
        );

        const unpackMessage =
            UNPACK_DIAGNOSTICS[record.geoType]?.[unpacked.err];
        if (unpackMessage) {
            pushGeometryError(diagnostics, index, unpackMessage);
            return;
        }

        const vertices = unpacked.vertices.map(p=>p.map(cast));
        const dp = Array.isArray(record.dp) ? record.dp.flat() : [];
        const validation = validateKvVerticesDetailed(vertices, {...settings, dp});
        if (validation.malformed) {
            pushGeometryError(
                diagnostics,
                index,
                "После распаковки геометрия содержит некорректные координаты",
            );
            return;
        }

        // Области наблюдения — сетки точек; их собственный объём не является источником.
        if (record.targ === 3) return;
        for (const [check, message] of GEOMETRY_CHECK_DIAGNOSTICS) {
            if (validation.checks[check] === false) {
                const certificate = validation.measurements.certificate;
                const point = certificate?.location;
                const detail = point ? ` (u,v,w = ${point.map(x=>Number(x.toPrecision(5))).join(", ")})`
                    : certificate?.status === "unresolved" ? ` (подобласть ${certificate.lo.join(",")} … ${certificate.hi.join(",")})` : "";
                pushGeometryError(diagnostics, index, message + detail);
                break; // одна первичная причина вместо каскада следствий
            }
        }
        for (const message of validation.warnings) diagnostics.push(createWarning({
            tab: TABS.ELEMENTS, row: index + 1, property: "geo", message,
        }));
        if (validation.valid && dp.length===3 && dp.every(n=>Number.isSafeInteger(n) && n>0))
            blocks.push({row:index, record, vertices, dp, qualityWarning:validation.warnings.some(w=>w.startsWith("Тонкий"))});
    });

    const general = {...model.general, ...settings};
    const moving = blocks.some(b=>b.record.indMove>0);
    const frame = moving ? buildGeometryTimeModel(model,model.moves ?? [],0).model : model;
    const moved = blocks.some(b=>frame.elements[b.row]!==b.record);
    const referenceMed = moved && med ? analyzeMed({...model,elements:model.elements.map(r=>({...r,indMove:0}))}) : med;
    const reference = validateSubdivision(blocks,general,referenceMed);
    const current = moved && !reference.errors.size
        ? validateSubdivision(blocks.map(b=>({...b,record:frame.elements[b.row]})),general,med,{reference:reference.plan})
        : reference;
    for (const [row,message] of current.errors) pushGeometryError(diagnostics,row,message);
    for (const [row,message] of current.warnings) {
        const existing = diagnostics.find(d=>d.row===row+1 && d.tab===TABS.ELEMENTS && d.message.startsWith("Тонкий или сильно скошенный ЭО"));
        if (existing) existing.message=message;
        else diagnostics.push(createWarning({tab:TABS.ELEMENTS,row:row+1,property:"geo",message}));
    }
}

function pushGeometryError(diagnostics, index, message) {
    diagnostics.push(
        createError({
            tab: TABS.ELEMENTS,
            row: index + 1,
            property: "geo",
            message,
        })
    );
}

function validateRecordOrder(elements, diagnostics) {
    let maximumTarg = null;
    let nonModelTwoSeen = false;

    elements.forEach((record, index) => {
        const targ = record?.targ;

        if (!VALID_TARG.has(targ)) return;

        if (maximumTarg !== null && targ < maximumTarg) {
            diagnostics.push(
                createError({
                    tab: TABS.ELEMENTS,
                    row: index + 1,
                    property: "targ",
                    message:
                        "Записи elements должны располагаться по "
                        + "неубыванию targ (0, 1, 2, 3)",
                })
            );
        }

        maximumTarg = maximumTarg === null
            ? targ
            : Math.max(maximumTarg, targ);

        if (targ !== 0 || !VALID_MODEL.has(record?.model)) return;

        if (record.model === 2) {
            if (nonModelTwoSeen) {
                diagnostics.push(
                    createError({
                        tab: TABS.ELEMENTS,
                        row: index + 1,
                        property: "model",
                        message:
                            "В группе targ = 0 записи с model = 2 "
                            + "должны предшествовать остальным",
                    })
                );
            }
        }
        else {
            nonModelTwoSeen = true;
        }
    });
}

function hasCompleteShape(value, { rows, columns }) {
    return Array.isArray(value) &&
        value.length === rows &&
        Array.from(value).every(row =>
            Array.isArray(row) &&
            row.length === columns &&
            Array.from(row).every(cell =>
                cell !== null &&
                cell !== undefined
            )
        );
}

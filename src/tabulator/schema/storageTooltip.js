import { propertyStoragePath } from "../../services/model/modelSerializer.js";

// Only stored fields have a path of their own. Follow the same dependencies
// the editor uses to calculate a derived column, including nested computations.
function storedPaths(properties, name) {
    const property = properties[name];
    if (!property.compute) return [propertyStoragePath(name, property)];
    return property.compute.dependencies.flatMap(key => storedPaths(properties, key));
}

export function storageTooltipText(schema, name, description = "") {
    const fields = schema.views?.storageTooltips;
    if (fields !== true && !fields?.includes(name)) return description;

    const property = schema.properties[name];
    let source = property?.tooltipSource ?? schema.views.references?.[name]?.tooltipSource;
    if (!source && property) {
        const paths = [...new Set(storedPaths(schema.properties, name))];
        source = property.compute ? `по ${paths.join(", ")}` : paths[0];
    }

    if (!source) return description;
    return description ? `(${source}) ${description}` : source;
}

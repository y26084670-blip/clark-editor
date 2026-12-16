using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace Clark.JobServer;

// Keep the interpretation of input3XX in sync with Editor and ClarkOM.psm1.
// The job supplies data and a model identifier, never a program path.
internal static class OmCalculation
{
    internal static bool ValidToken(string value) =>
        Regex.IsMatch(value, @"\A[A-Za-z0-9][A-Za-z0-9._-]{0,63}\z") &&
        !value.Contains("..") && JobWorkspace.SafePart(value);

    internal static JsonElement ReadObject(string path, bool firstLine = false)
    {
        var file = new FileInfo(path);
        if (!file.Exists || file.Attributes.HasFlag(FileAttributes.ReparsePoint) ||
            file.Length is 0 or > 4 * 1024 * 1024)
            throw new InvalidDataException($"Требуется обычный файл {file.Name} размером до 4 МиБ.");
        try
        {
            using var reader = new StreamReader(path, new UTF8Encoding(false, true));
            var text = firstLine ? reader.ReadLine() ?? "" : reader.ReadToEnd();
            var item = JsonElement.Parse(text, new JsonDocumentOptions { AllowDuplicateProperties = false });
            if (item.ValueKind == JsonValueKind.Object) return item;
        }
        catch (Exception ex) when (ex is JsonException or DecoderFallbackException)
        {
            throw new InvalidDataException($"Проверьте JSON в файле {file.Name}.", ex);
        }
        throw new InvalidDataException($"В файле {file.Name} ожидается объект JSON.");
    }

    public static void ValidateInput(string root, string calculationType, SolverDiscovery solver)
    {
        var input = Path.Combine(root, "input3XX");
        var files = Directory.EnumerateFiles(input).ToDictionary(path => Path.GetFileName(path)!,
            StringComparer.OrdinalIgnoreCase);
        bool active = files.TryGetValue("om-client.json", out var selector);
        if (active && files.ContainsKey("_om-client.json"))
            throw new InvalidDataException("В input3XX одновременно найдены om-client.json и _om-client.json.");
        if (calculationType == "solver" && !active) return;
        if (calculationType != "modelica" || !active)
            throw new InvalidDataException("Выбранный тип расчёта не соответствует настройке OM в input3XX.");

        var selection = ReadObject(selector!);
        string Field(string key)
        {
            if (selection.TryGetProperty(key, out var item) && item.ValueKind == JsonValueKind.String &&
                item.GetString() is { } value && ValidToken(value)) return value;
            throw new InvalidDataException($"Недопустимое поле {key} в om-client.json.");
        }
        if (!selection.TryGetProperty("schema", out var schema) || schema.ValueKind != JsonValueKind.String ||
            !schema.ValueEquals("clark-om-client/1"))
            throw new InvalidDataException("Неподдерживаемый формат om-client.json.");
        var model = Field("model");
        if (!solver.OmModels().Contains(model, StringComparer.Ordinal))
            throw new InvalidDataException($"На сервере недоступна модель OM «{model}».");
        if (!files.TryGetValue("general.txt", out var general) ||
            !ReadObject(general, firstLine: true).TryGetProperty("doubleFloat", out var precision) ||
            precision.ValueKind != JsonValueKind.True)
            throw new InvalidDataException("Для OM требуется REAL64 (doubleFloat=true в первой строке general.txt).");
        var names = new HashSet<string>(StringComparer.OrdinalIgnoreCase) { "om-client.json" };
        foreach (var name in new[] { Field("dataFile"), Field("couplingFile") })
        {
            if (!name.EndsWith(".json", StringComparison.OrdinalIgnoreCase) || !names.Add(name) ||
                !files.TryGetValue(name, out var path))
                throw new InvalidDataException("Укажите в om-client.json два разных файла JSON из input3XX.");
            ReadObject(path);
        }
    }
}

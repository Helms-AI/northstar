// Runs the embedded engine modules in QuickJS. The build generates embedded.h.

#include "bridge.h"

#include <stdlib.h>
#include <string.h>

#include "quickjs.h"

typedef struct {
    const char *name;
    const char *source;
    size_t length;
} EmbeddedModule;

#include "embedded.h"

// A runaway script fails cleanly here instead of using up the machine's memory.
static const size_t MEMORY_LIMIT = 64 * 1024 * 1024;
// The engine follows dependencies one call per step. macOS gives the main thread 8 MB.
static const size_t STACK_LIMIT = 4 * 1024 * 1024;

static JSValue compile(JSContext *context, const char *name) {
    for (size_t i = 0; i < sizeof(embedded_modules) / sizeof(embedded_modules[0]); i++) {
        const EmbeddedModule *module = &embedded_modules[i];
        if (strcmp(module->name, name) == 0) {
            return JS_Eval(context, module->source, module->length, name, JS_EVAL_TYPE_MODULE | JS_EVAL_FLAG_COMPILE_ONLY);
        }
    }
    return JS_ThrowReferenceError(context, "Module %s is not embedded", name);
}

static JSModuleDef *load_module(JSContext *context, const char *name, void *opaque) {
    (void)opaque;
    JSValue compiled = compile(context, name);
    if (JS_IsException(compiled)) return NULL;
    // The context keeps the module alive after this reference is released.
    JSModuleDef *module = JS_VALUE_GET_PTR(compiled);
    JS_FreeValue(context, compiled);
    return module;
}

/// Returns the entry module's exports, or an exception.
static JSValue load_entry(JSContext *context) {
    JSValue compiled = compile(context, embedded_entry);
    if (JS_IsException(compiled)) return compiled;
    JSModuleDef *module = JS_VALUE_GET_PTR(compiled);
    JSValue finished = JS_EvalFunction(context, compiled);
    if (JS_IsException(finished)) return finished;
    JSContext *pending;
    while (JS_ExecutePendingJob(JS_GetRuntime(context), &pending) > 0) {}
    int fulfilled = JS_PromiseState(context, finished) == JS_PROMISE_FULFILLED;
    JS_FreeValue(context, finished);
    if (!fulfilled) return JS_ThrowInternalError(context, "The engine did not start");
    return JS_GetModuleNamespace(context, module);
}

static void read_reply(JSContext *context, JSValue value, NorthstarReply *reply) {
    JSValue code = JS_GetPropertyStr(context, value, "exitCode");
    JSValue output = JS_GetPropertyStr(context, value, "output");
    int exit_code;
    size_t length;
    const char *text = JS_IsString(output) ? JS_ToCStringLen(context, &length, output) : NULL;
    if (text && JS_IsNumber(code) && JS_ToInt32(context, &exit_code, code) == 0) {
        reply->output = malloc(length + 1);
        if (reply->output) {
            memcpy(reply->output, text, length);
            reply->length = length;
            reply->exit_code = exit_code;
        }
    }
    if (text) JS_FreeCString(context, text);
    JS_FreeValue(context, output);
    JS_FreeValue(context, code);
}

NorthstarReply northstar_answer(const char *input, size_t length) {
    NorthstarReply reply = {70, NULL, 0};
    JSRuntime *runtime = JS_NewRuntime();
    if (!runtime) return reply;
    JS_SetMemoryLimit(runtime, MEMORY_LIMIT);
    JS_SetMaxStackSize(runtime, STACK_LIMIT);
    JS_SetModuleLoaderFunc(runtime, NULL, load_module, NULL);
    // The process exits after one reply, so the runtime is never freed.
    JSContext *context = JS_NewContext(runtime);
    if (!context) return reply;
    JSValue exports = load_entry(context);
    if (JS_IsException(exports)) return reply;
    JSValue function = JS_GetPropertyStr(context, exports, "answer");
    JSValue arguments[] = {JS_NewStringLen(context, input, length), JS_NewStringLen(context, embedded_config, embedded_config_length)};
    if (JS_IsException(arguments[0]) || JS_IsException(arguments[1])) return reply;
    JSValue value = JS_Call(context, function, JS_UNDEFINED, 2, arguments);
    if (!JS_IsException(value)) read_reply(context, value, &reply);
    return reply;
}

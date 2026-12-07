#include <NativeScript/node_api.h>
#include "rapier_napi.h"

static napi_module rapier_napi_module = {
    .nm_version = NAPI_MODULE_VERSION,
    .nm_flags = 0,
    .nm_filename = __FILE__,
    .nm_register_func = napi_register_module_v1,
    .nm_modname = "rapier_napi",
    .nm_priv = NULL,
    .reserved = {0},
};

__attribute__((constructor))
static void rapier_napi_register_static_module(void) {
    napi_module_register(&rapier_napi_module);
}

void rapier_napi_force_link(void) {
    /* Intentional no-op symbol anchor for static linking. */
}

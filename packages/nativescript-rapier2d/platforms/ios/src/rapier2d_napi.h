#ifndef RAPIER2D_NAPI_H
#define RAPIER2D_NAPI_H

#include <NativeScript/node_api.h>

#ifdef __cplusplus
extern "C" {
#endif

extern napi_value napi_register_module_v1(napi_env env, napi_value exports);
void rapier2d_napi_force_link(void);

#ifdef __cplusplus
}
#endif

#endif /* RAPIER2D_NAPI_H */

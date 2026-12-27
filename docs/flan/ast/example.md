Flan AST types: example
=======================

The program `const n = it.length; [n, hole * (n), n.f(1)]`, as `flan`
parses a program file (a `Program` whose body is a block without braces),
parses to this AST (written in FVAL1, with the spans left out). Its array is a
call of `concat` on the empty array, with `intrinsics.array(n)`,
`intrinsics.emptyArray(n)`, and `intrinsics.array(n.f(1))`:

```json5
#core.flan.ast.Program@1 {
  body: #core.flan.ast.Block@1 {
    statements: [
      #core.flan.ast.Call@1 {
        message: #core.flan.ast.Message@1 {
          args: [
            #core.flan.ast.Call@1 {
              message: #core.flan.ast.Message@1 {
                args: [
                  #core.flan.ast.VarRef@1 {
                    name: @n
                  }
                ],
                name: @array
              },
              target: #core.flan.ast.Intrinsics@1(null)
            },
            #core.flan.ast.Call@1 {
              message: #core.flan.ast.Message@1 {
                args: [
                  #core.flan.ast.VarRef@1 {
                    name: @n
                  }
                ],
                name: @emptyArray
              },
              target: #core.flan.ast.Intrinsics@1(null)
            },
            #core.flan.ast.Call@1 {
              message: #core.flan.ast.Message@1 {
                args: [
                  #core.flan.ast.Call@1 {
                    message: #core.flan.ast.Message@1 {
                      args: [
                        #core.flan.ast.Literal@1 {
                          value: 1
                        }
                      ],
                      name: @f
                    },
                    target: #core.flan.ast.VarRef@1 {
                      name: @n
                    }
                  }
                ],
                name: @array
              },
              target: #core.flan.ast.Intrinsics@1(null)
            }
          ],
          name: @concat
        },
        target: #core.flan.ast.Literal@1 {
          value: []
        }
      }
    ],
    vars: [
      #core.flan.ast.VarDef@1 {
        expr: #core.flan.ast.Call@1 {
          message: #core.flan.ast.Message@1 {
            args: [],
            name: @"get length"
          },
          target: #core.flan.ast.VarRef@1 {
            name: @it
          }
        },
        name: @n
      }
    ]
  }
}
```

As `fvi`'s top-level program, the same text is a `Program` whose body is a
`Function` of `emit result` and `it` whose `expr` is that `Block`, but with
its statement a `Call` of `op ()` on the `VarRef` of `emit result`, its
message made at run time, emitting the array.

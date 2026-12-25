import {
  proxyPersonalFinanceApiRequest,
  type PersonalFinanceApiProxyEnv,
  type RecipeApiProxyContext,
} from "../auth/routing";

type PersonalFinancePagesContext = RecipeApiProxyContext & {
  env: PersonalFinanceApiProxyEnv;
};

export const onRequest = (context: PersonalFinancePagesContext) =>
  proxyPersonalFinanceApiRequest(context);

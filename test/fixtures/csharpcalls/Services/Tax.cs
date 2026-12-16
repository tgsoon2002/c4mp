namespace Shop.Services
{
    public static class Tax
    {
        public static decimal Vat(decimal a) => a;
    }

    public class Repo : Shop.Models.IRepo
    {
        public void Save(Shop.Models.Order o) { }
    }
}
